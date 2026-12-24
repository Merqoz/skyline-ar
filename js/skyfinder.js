// ---------------------------------------------------------------------------
// Finding the real skyline in a camera picture, and how far the drawn one is
// off: the matching step behind Align and Align by itself.
//
//   1. The line between sky and land, found across the whole picture on its
//      own (skyLine): in each column the first step down from the sky,
//      scored for "sky above, land below" from several clues at once —
//      a change of brightness or colour, how sharp it is, which way it goes,
//      smooth above and textured below (edgeMap) — and the clear steps below
//      it as candidates (a cloud's top or base can come first). Trees are
//      told from land by their jagged tops.
//   2. The puzzle (puzzleMatch): the terrain's skyline slid over that line
//      for every turn within reach, with the tilt that lays the most land on
//      it, each column counting by whichever candidate fits and by how far
//      its skyline is (distWeight: near hills, a few metres of GPS out, count
//      little). The best turn must stand out from every other.
//   3. When nothing fits near: the puzzle all the way round, at several
//      scales of the drawn world (pickScaled).
//   4. The precise fit (fitToLine): a small puzzle of its own near that
//      answer, in each column the candidate nearest the skyline placed there
//      (pickLine), then turn, tilt, roll — and the zoom and where you stand
//      (fitPoseFull) — fitted robustly; with how sure it is: how much of the
//      skyline agrees and how closely, whether another turn would have fitted
//      nearly as well, and whether the skyline has the shape to tell turns
//      apart at all (a flat sea horizon tells tilt, never turn).
//
// Pure functions on ImageData-shaped objects ({ data, width, height }): the
// tests run them on made-up pictures without a browser.
// ---------------------------------------------------------------------------

const RAD = 180 / Math.PI, DEG = Math.PI / 180;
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
 * like edges score 1, so they do not depend on exposure. snowFoot: an edge
 * just below a step up to something brighter counts for little (the foot of
 * a snow cap). skyLine, taking the first step from the sky down and keeping
 * the next ones too, does without — a white cloud behind a ridge makes the
 * same pattern.
 */
export function edgeMap(img, top, bottom, { snowFoot = true } = {}) {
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
  for (let x = 0; snowFoot && x < W; x++) {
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


/**
 * The drawn skyline, one row per column over a field wider than the picture
 * by `ext` columns either side (so it can be slid by the compass's error):
 * pred.y[x + ext] for picture column x, NaN where nothing projects; pred.w
 * the same for weights (near ridges count less: trees and the model's coarse
 * grid put them out by more).
 */
export function predicted(y, w, ext, geo = null) {
  return { y, w, ext, geo, at(x) {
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
 * How much a stretch of skyline d metres away counts in a match. A few
 * metres of error in where you stand (GPS), how high your eyes are or the
 * terrain grid turn a hill by e/d radians — 5 m is a degree at 300 m and a
 * thirtieth of one at 10 km — so near hills count for little, far ridges
 * fully: half at NEAR_M, 0.8 at twice that, 0.08 at 300 m.
 */
export const NEAR_M = 1000;
export function distWeight(d) {
  if (!Number.isFinite(d)) return 1;
  return 1 / (1 + (NEAR_M / Math.max(d, 1)) ** 2);
}

/**
 * How closely a fit lays the line on the skyline, beyond whether it lies
 * within the inlier band: each column within the band counts by a bell
 * SHARP_DEG wide (a pixel at the least) — a skyline that only looks alike
 * fits loosely, the right one to a pixel or so. A precise fit's `sharp` is
 * that summed over the line's land, as a share of it.
 */
export const SHARP_DEG = 0.15;
const sharpPx = (ppd) => Math.max(1, SHARP_DEG * ppd);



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
  let wAll = 0, wIn = 0, ss = 0, nIn = 0, cols = 0, sharp = 0;
  const inlier = 0.45 * ppd, sh = sharpPx(ppd);
  for (let x = 0; x < W; x++) {
    const yc = pred.at(x - s);
    if (!Number.isFinite(yc)) continue;
    const w = pred.weight(x - s);
    wAll += w;
    cols++;
    const ym = yMeas[x];
    if (!Number.isFinite(ym)) continue;
    const e = ym - (yc + p + q * (x - cx));
    if (Math.abs(e) <= inlier) { wIn += w; ss += e * e; nIn++; sharp += Math.exp(-0.5 * (e / sh) ** 2); }
  }
  const rmsPx = nIn ? Math.sqrt(ss / nIn) : Infinity;
  const sig = Math.max(rmsPx, 0.35);
  // standard errors from the fit's normal matrix, scaled to the residuals
  const se = info ? [Math.sqrt(Math.max(0, info[0][0])), Math.sqrt(Math.max(0, info[1][1]))].map(v => v * sig) : [Infinity, Infinity];
  return {
    s, p, q,
    rmsDeg: rmsPx / ppd,
    coverage: wAll > 0 ? wIn / wAll : 0,
    inliers: nIn, columns: cols, sharpSum: sharp,
    sigmaYawDeg: se[0] / ppd, sigmaPitchDeg: se[1] / ppd,
  };
}

/**
 * fitPose with more to fit, for the precise step in the app: besides turn s,
 * tilt p and roll q, the zoom z (the camera's own field of view against the
 * one drawn with: z > 1, the picture is narrower than drawn) and where you
 * stand — E, N, U metres east, north and up of where the skyline was drawn
 * from. Each is kept near what is known of it by a prior: z near 1
 * (sigmaZoom), E and N within the GPS's accuracy (sigmaPosM), U within
 * sigmaUpM. A near hill moves with where you stand (by metres ÷ distance),
 * a far ridge hardly at all, so where both show they tell turn and standing
 * place apart; where only far ridges show, E, N and U stay at what the
 * priors say. pred.geo = { d, az, el } per drawn column (metres, degrees).
 *
 * The model, for picture column x: the drawn column u under it (through the
 * zoom about the middle and the turn), the drawn row there moved by where
 * you stand (dx along, dy down: parallax), lifted p, tipped q, zoomed z:
 *   u = cx + (x − cx)/z − s,  row = pred(u − dx) + dy
 *   ŷ(x) = cy + z·(row + p + q·(x − cx)/z − cy)
 * Robust (Huber, then Tukey) Gauss–Newton.
 * In two steps, so near hills lend no zoom or turn to what is their
 * parallax: turn, tilt, roll and zoom from the ridges beyond 1.5–3 km (no
 * zoom if there are too few), then where you stand, near hills and all,
 * the zoom held. Returns fitPose's shape plus { z, E, N, U, sigmaZoom,
 * sigmaPosM, sigmaUpM, nearCols (columns of near hills, within 1.5 km, that
 * fit: what tells where you stand), farCols (the far ridge's weight: what
 * tells the zoom), zoomVif, rowAt(x) }.
 *
 * zoomVif: how much of what the picture says about the zoom it says about
 * the turn, tilt and roll as well (the variance inflation factor: 1, none;
 * in the thousands, the zoom cannot be told from them). A smooth skyline at
 * one height is the usual case: drawn wider, it lies lower and less steep,
 * which a tilt and a turn put right nearly as well — a clean picture then
 * gives a small sigmaZoom that is still not to be trusted.
 */
export function fitPoseFull(yMeas, conf, pred, ppd, s0, p0, {
  iters = 12, huberDeg = 0.3, cy, sigmaPosM = 8, sigmaUpM = 5, sigmaZoom = 0.05, q0 = 0, nearFloor = 0.25,
} = {}) {
  const W = yMeas.length, cx = (W - 1) / 2, dH = huberDeg * ppd, kap = ppd * RAD, geo = pred.geo;
  // the zoom is about the picture's middle row, which only the caller knows: without it, no zoom
  const cyRow = Number.isFinite(cy) ? cy : 0;
  if (!Number.isFinite(cy)) sigmaZoom = 1e-6;
  const NPAR = 7;                                    // s, p, q, E, N, U, z
  const prior = [0, 0, 0, sigmaPosM, sigmaPosM, sigmaUpM, sigmaZoom];
  const mean = [0, 0, 0, 0, 0, 0, 1];
  const sPx2 = (0.25 * ppd) ** 2;                    // the residuals' expected spread: the priors weigh against it
  // each drawn column's parallax factors, once: px per metre (κ/d), the bearing's cos and sin, tan(elevation)
  const nG = pred.y.length, kd0 = new Float64Array(nG), ca0 = new Float64Array(nG), sa0 = new Float64Array(nG), te0 = new Float64Array(nG);
  if (geo) {
    for (let i = 0; i < nG; i++) {
      const d = geo.d[i], a = geo.az[i] * DEG, e = geo.el[i] * DEG;
      if (!Number.isFinite(d) || !Number.isFinite(a)) continue;
      kd0[i] = kap / Math.max(d, 30); ca0[i] = Math.cos(a); sa0[i] = Math.sin(a); te0[i] = Number.isFinite(e) ? Math.tan(e) : 0;
    }
  }
  /** The model at picture column x for parameters P, and (if J is given) its derivatives — exact, but for the parallax's own drift. */
  const model = (x, P, J = null) => {
    const [s, p, q, E, N, U, z] = P;
    const u = cx + (x - cx) / z - s;
    let dx = 0, dy = 0, kd = 0, ca = 0, sa = 0, te = 0;
    if (geo && (E || N || U || J)) {
      // the point that lands here came from dx further back: its factors from there (twice, as dx depends on them)
      for (let k = 0; k < 2; k++) {
        const gi = Math.round(u - dx + pred.ext);
        if (gi < 0 || gi >= nG || !kd0[gi]) { kd = 0; dx = 0; dy = 0; break; }
        kd = kd0[gi]; ca = ca0[gi]; sa = sa0[gi]; te = te0[gi];
        dx = kd * (-E * ca + N * sa);
        dy = kd * (U - (E * sa + N * ca) * te);
      }
    }
    const uu = u - dx, row = pred.at(uu);
    if (!Number.isFinite(row)) return NaN;
    if (J) {
      const slope = pred.at(uu + 0.5) - pred.at(uu - 0.5);
      if (!Number.isFinite(slope)) return NaN;
      J[0] = -z * slope;
      J[1] = z;
      J[2] = x - cx;
      J[3] = z * kd * (slope * ca - sa * te);
      J[4] = -z * kd * (slope * sa + ca * te);
      J[5] = z * kd;
      J[6] = (row + dy + p - cyRow) - slope * (x - cx) / z;
    }
    return cyRow + z * (row + dy + p - cyRow) + q * (x - cx);
  };
  const drawnCol = (x, P) => cx + (x - cx) / P[6] - P[0];
  const lim = [3 * ppd, 3 * ppd, 0.05, 3 * sigmaPosM, 3 * sigmaPosM, 3 * sigmaUpM, 0.03];
  // One robust Gauss–Newton over the parameters marked free (the rest held), each column weighed by weightAt.
  const solve = (P0, free, weightAt) => {
    const P = P0.slice(), idx = free.flatMap((f, a) => (f ? [a] : [])), m = idx.length;
    const Jall = new Float64Array(NPAR), J = new Float64Array(m);
    let inv = null, Adiag = null;
    for (let it = 0; it < iters; it++) {
      const A = Array.from({ length: m }, () => new Float64Array(m)), g = new Float64Array(m);
      let n = 0;
      for (let x = 0; x < W; x++) {
        const ym = yMeas[x];
        if (!Number.isFinite(ym)) continue;
        const y0 = model(x, P, Jall);
        if (!Number.isFinite(y0)) continue;
        for (let i = 0; i < m; i++) J[i] = Jall[idx[i]];
        const e = ym - y0, ae = Math.abs(e), c = 3.5 * dH;
        const wr = it < 3 ? (ae <= dH ? 1 : dH / ae) : (ae >= c ? 0 : (1 - (ae / c) ** 2) ** 2);
        const w = wr * weightAt(x, P) * (0.25 + conf[x]);
        if (!(w > 0)) continue;
        for (let i = 0; i < m; i++) {
          g[i] += w * J[i] * e;
          for (let j = 0; j < m; j++) A[i][j] += w * J[i] * J[j];
        }
        n++;
      }
      if (n < 8) return null;
      Adiag = A.map((r, i) => r[i]);
      for (let i = 0; i < m; i++) {
        const a = idx[i];
        if (prior[a]) { A[i][i] += sPx2 / prior[a] ** 2; g[i] += sPx2 * (mean[a] - P[a]) / prior[a] ** 2; }
        A[i][i] += 1e-6;
      }
      inv = invertN(A);
      if (!inv) return null;
      let small = true;
      for (let i = 0; i < m; i++) {
        let d = 0;
        for (let j = 0; j < m; j++) d += inv[i][j] * g[j];
        const a = idx[i];
        P[a] += clamp(d, -lim[a], lim[a]);
        if (Math.abs(d) > (a === 6 ? 1e-4 : a >= 3 ? 0.05 : 0.01)) small = false;
      }
      if (small) break;
    }
    const varOf = (a) => { const i = idx.indexOf(a); return i < 0 || !inv ? Infinity : Math.max(0, inv[i][i]); };
    const vif = (a) => { const i = idx.indexOf(a); return i < 0 || !inv || !Adiag ? Infinity : inv[i][i] * Adiag[i]; };
    return { P, varOf, vif };
  };
  // First turn, tilt, roll and zoom, from the far ridges (where you stand hardly moves them): near hills
  // would otherwise lend a zoom and a turn to what is their parallax. Then where you stand, near hills
  // and all, with the zoom held.
  const farW = (x, P) => {
    const gi = Math.round(drawnCol(x, P) + pred.ext), d = geo ? geo.d[gi] : NaN;
    if (!Number.isFinite(d)) return pred.weight(drawnCol(x, P));
    return clamp((d - 1500) / 1500, 0, 1);         // nothing within 1.5 km, everything beyond 3 km
  };
  const nearW = (x, P) => Math.max(nearFloor, pred.weight(drawnCol(x, P)));
  // (with too little far ridge to go by, no zoom: turn, tilt and roll from all of it)
  let farSum = 0;
  for (let x = 0; x < W; x++) if (Number.isFinite(yMeas[x]) && Number.isFinite(pred.at(drawnCol(x, [s0, p0, q0, 0, 0, 0, 1])))) farSum += farW(x, [s0, p0, q0, 0, 0, 0, 1]);
  const zoomFree = farSum >= 30 && sigmaZoom > 1e-5;
  const A1 = zoomFree ? solve([s0, p0, q0, 0, 0, 0, 1], [1, 1, 1, 0, 0, 0, 1], farW)
    : solve([s0, p0, q0, 0, 0, 0, 1], [1, 1, 1, 0, 0, 0, 0], nearW);
  if (!A1) return null;
  const fitWhere = geo && (sigmaPosM > 0.01 || sigmaUpM > 0.01);
  const B1 = fitWhere ? solve(A1.P, [1, 1, 1, 1, 1, 1, 0], nearW) : null;
  const P = (B1 ?? A1).P;
  const varOf = (a) => (a === 6 ? (zoomFree ? A1.varOf(6) : Infinity) : !B1 ? A1.varOf(a) : B1.varOf(a));
  const weightAt = nearW;
  // residuals at the fit; how many of the columns that fit were near hills (what tells where you stand)
  let wAll = 0, wIn = 0, ss = 0, nIn = 0, cols = 0, nearIn = 0, sharp = 0;
  const inlier = 0.45 * ppd, sh = sharpPx(ppd);
  for (let x = 0; x < W; x++) {
    const yc = model(x, P);
    if (!Number.isFinite(yc)) continue;
    const w = weightAt(x, P);
    wAll += w;
    cols++;
    const ym = yMeas[x];
    if (!Number.isFinite(ym)) continue;
    const e = ym - yc;
    if (Math.abs(e) <= inlier) {
      wIn += w; ss += e * e; nIn++; sharp += Math.exp(-0.5 * (e / sh) ** 2);
      const gi = Math.round(drawnCol(x, P) + pred.ext);
      if (geo && geo.d[gi] < 1500) nearIn++;
    }
  }
  const rmsPx = nIn ? Math.sqrt(ss / nIn) : Infinity;
  const sig = Math.max(rmsPx, 0.35);
  const se = (a) => Math.sqrt(varOf(a)) * sig;
  const [s, p, q, E, N, U, z] = P;
  return {
    s, p, q, z, E, N, U,
    rmsDeg: rmsPx / ppd,
    coverage: wAll > 0 ? wIn / wAll : 0,
    inliers: nIn, columns: cols, sharpSum: sharp,
    sigmaYawDeg: se(0) / ppd, sigmaPitchDeg: se(1) / ppd,
    sigmaZoom: se(6), sigmaPosM: Math.max(se(3), se(4)), sigmaUpM: se(5), zoomVif: zoomFree ? A1.vif(6) : Infinity,
    nearCols: nearIn, farCols: Math.round(farSum),
    rowAt: (x) => model(x, P),
  };
}

/** The inverse of a small square matrix (Gauss–Jordan with pivoting), or null. */
export function invertN(M) {
  const n = M.length, A = M.map((r, i) => { const a = new Float64Array(2 * n); a.set(r); a[n + i] = 1; return a; });
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    if (!(Math.abs(A[piv][c]) > 1e-12)) return null;
    [A[c], A[piv]] = [A[piv], A[c]];
    const k = 1 / A[c][c];
    for (let j = 0; j < 2 * n; j++) A[c][j] *= k;
    for (let r = 0; r < n; r++) {
      if (r === c || !A[r][c]) continue;
      const f = A[r][c];
      for (let j = 0; j < 2 * n; j++) A[r][j] -= f * A[c][j];
    }
  }
  return A.map(r => Array.from(r.subarray(n)));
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

// ---------------------------------------------------------------------------
// The wide search: the line between sky and land, and the drawn world fitted
// to it like a puzzle piece to its gap.
//
// Matching edge scores near the drawn skyline works when the compass is a
// few degrees out. Beside a car, a road sign or a power line it can be out by
// 20° or 30°, and its error changes as you turn — then the drawn skyline at
// the wrong bearing has nothing to do with the hills in the picture. So
// first find the line between sky and land as it is, across the whole
// picture, without the drawn skyline: in each column, the first clear step
// down from the sky to something that lasts — and the next two below it, as
// candidates, because the first can be the top or the base of a cloud, with
// the ridge further down. Thin cloud edges and haze bands are stepped over
// (the sky goes on below them); trees are told from far land by their zigzag
// and their darkness. Then slide the terrain's skyline
// — all 360° of it, and the nearer skylines that show when haze hides the
// far ridges — over that line for every turn within ±45° and every tilt
// within a few degrees, and keep the fit where the stretches of land lie on
// it — each column by whichever of its candidates fits — and no tree top
// stands below terrain that should show above it (trees may hide the
// terrain, never the other way round). The fine fit after it takes, in each
// column, the candidate nearest the skyline as the puzzle placed it.
// ---------------------------------------------------------------------------

/**
 * The line between sky and land, wherever it is: in each column of rows
 * r0…r1, the first clear step down from the sky (an edge score of at least
 * `theta`) with something lasting below it (the colour 3–14 rows down
 * differs from the sky just above by `landDev` or more): land, a tree, a
 * cloud bank — not a thin cloud's edge or a haze band. Then each column is
 * marked as trees (the line zigzags, or is dark below and somewhat rough) or
 * land (smooth: far hills and ridges).
 *
 * With `model` — the sky model's chances per pixel ({ sky, land, near },
 * Float32Arrays W·H, NaN where it has no answer; js/ai/skynet.js) — the line
 * is where the sky gives way to land: in each column the first place the
 * chance of sky falls through ½ with land below (sky that meets something
 * near — a window bar, a lamp, a tree — gives no line there, and the column
 * is read on below it), set onto the picture's own edge within 3 rows. The
 * steps are not needed. (`sky` alone, an older form: land is all the rest.)
 *
 * Below the first step, the next clear ones (an edge score of `thetaBelow`
 * or more) that also last — each below the end of the edge before it, and 4
 * rows on — are kept as candidates, up to `k` in all, the first one first: a
 * cloud's top and base can come before the ridge. puzzleMatch tries them
 * all; pickLine takes the one the match placed the skyline on.
 *
 * Returns { y (continuous rows, NaN where none), tree (1 where trees),
 * score (the edge score there, or the model's certainty), cand: { k, y,
 * score } (candidate j of column x at x·k + j; NaN where none; j = 0 is y) }.
 */
/**
 * Below a crossing from sky into something the sky model calls near (row r of column x; arrays W × H, NaN
 * where it gave no answer): is it the far land after all? A thin dark band between the sky and the sea — a
 * coast, low hills, mountains far off in haze — reads like a window's bar to the model. It is taken for land
 * when the sky just above is clear (0.85 or more within a degree), the model is sure of "near" somewhere in it (0.5 or more),
 * it is thinner than maxRows (a lamp, a window's frame: thicker), and no clear sky (0.8 or more) goes on below
 * it — a bar across the sky has the sky under it; the far land has the sea (sky-like, but less sure) or land.
 */
export function farLandBelow(S, L, N, W, H, x, r, maxRows) {
  let sa = 0;                                                      // clear sky within a degree above (a quarter of maxRows)
  for (let k = Math.max(0, r - Math.max(3, Math.round(maxRows / 4))); k < r; k++) { const sv = S[k * W + x]; if (Number.isFinite(sv) && sv > sa) sa = sv; }
  if (sa < 0.85) return false;
  let q = r, nb = 0, peak = 0;
  for (; q < H && q < r + maxRows; q++) {
    const j = q * W + x, sv = S[j];
    if (!Number.isFinite(sv) || sv >= 0.5) break;                 // the band ends: sky (or the sea) again
    const nv = N ? N[j] : 0, lv = L ? L[j] : 1 - sv;
    if (nv >= lv || nv >= 0.5) { nb++; if (nv > peak) peak = nv; }
  }
  if (!nb || peak < 0.5 || nb >= maxRows) return false;            // none sure, or near all the way down
  if (q >= H) return false;
  if (q < r + maxRows) {
    let s = 0, n = 0;
    for (let k = q; k < Math.min(H, q + 3); k++) { const sv = S[k * W + x]; if (Number.isFinite(sv)) { s += sv; n++; } }
    if (!n || s / n >= 0.8) return false;                          // clear sky under it: a bar across the sky
  }
  return true;
}

/**
 * Mountains far off in haze above the model's line: how clear their edge must be (minStep), how far up (upDeg),
 * the dip between it and the line's own edge (dip); and how they look — darker (by `darker`) and bluer (blue
 * less red, by `bluer`) than the sky just above their edge, the haze's own colour, and darker than that sky all
 * the way down to the line (by `gap`): a glow low in the sky, a cloud's base over it, is brighter, or yellower.
 */
export const FAINT = { minStep: 20, upDeg: 2.5, dip: 0.6, darker: 8, bluer: 15, gap: 10 };

export function skyLine(img, { r0 = 0, r1 = img.height - 1, theta = 0.08, thetaBelow = 0.35, landDev = 9, sky = null, model = null, k: K = 5, ppd = img.height / 75, farFrom = 0 } = {}) {
  const { data, width: W, height: H } = img;
  r0 = clamp(Math.round(r0), 0, H - 1); r1 = clamp(Math.round(r1), r0, H - 1);
  // brightness and blue-minus-red, summed down each column (means over any rows in O(1))
  const sumL = new Float32Array(W * (H + 1)), sumC = new Float32Array(W * (H + 1));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, o = y * W + x;
      sumL[o + W] = sumL[o] + 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      sumC[o + W] = sumC[o] + data[i + 2] - data[i];
    }
  }
  const mean = (x, a, b) => {
    a = clamp(a, 0, H - 1); b = clamp(b, a, H - 1);
    const n = b - a + 1;
    return [(sumL[(b + 1) * W + x] - sumL[a * W + x]) / n, (sumC[(b + 1) * W + x] - sumC[a * W + x]) / n];
  };
  const y = new Float32Array(W).fill(NaN), score = new Float32Array(W);
  const cy = new Float32Array(W * K).fill(NaN), cs = new Float32Array(W * K);
  const M = model ?? (sky ? { sky, land: null, near: null } : null);
  if (M) {
    // the model's word: where the sky gives way to land — not to something near, below which the sky may go on
    const S = M.sky, landAt = (i) => (M.land ? M.land[i] : 1 - S[i]), nearAt = (i) => (M.near ? M.near[i] : 0);
    for (let x = 0; x < W; x++) {
      // down the column: a stretch of sky, then land — the line. Sky, then something near: read on, but only
      // a clear stretch of sky below it (6 rows) can still lead to the line. Land with no sky above it: the
      // line is higher up, or hidden — none here (sky glinting in a window over the ground below is not sky).
      let run = 0, blocked = false;
      for (let r = Math.max(1, r0); r <= r1; r++) {
        const i = r * W + x, sv = S[i];
        if (!Number.isFinite(sv)) { run = 0; continue; }      // no answer here
        if (sv >= 0.5) { run++; continue; }
        if (run < (blocked ? 6 : 2)) {
          run = 0;
          if (landAt(i) >= 0.5 && landAt(i) > nearAt(i)) break;
          if (nearAt(i) >= 0.5) blocked = true;
          continue;
        }
        run = 0;
        let l = 0, nr = 0, n = 0;                        // what lies below: land, or something in front
        for (let q = r; q < Math.min(H, r + 6); q++) {
          const j = q * W + x;
          if (Number.isFinite(S[j])) { l += landAt(j); nr += nearAt(j); n++; }
        }
        // something in front (below it the sky may go on), unless it is the far land the model took for one: a
        // solid band (land or near, half or more) with no clear sky under it, at most 4° tall, and no higher
        // than farFrom (over any terrain within reach, it is no land)
        let far = false;
        if (!n || nr >= l || l / n < 0.4) {
          if (!(n && r >= farFrom && nr >= l && (l + nr) / n >= 0.5 && farLandBelow(S, M.land, M.near, W, H, x, r, Math.round(4 * ppd)))) { blocked = true; continue; }
          far = true;
        }
        const solid = (l + nr) / n;
        l /= n;
        const a = S[(r - 1) * W + x], b = sv;
        let yy = r - 0.5 + clamp((a - 0.5) / (a - b), 0, 1);       // where the chance of sky crosses ½ (row centres at q + ½)
        // onto the picture's own edge — as far as the model is unsure: when its sky fades (from 0.9 to 0.1)
        // within 2 rows it is sure to the row and is taken as it is; otherwise half the fade sets the reach
        // (2–3 rows), and of two edges as strong the nearer wins. The strongest change from the 3 rows above to the 3 below
        // (the boundary between rows q − 1 and q is at q), to a fraction of a row by a parabola through its neighbours.
        let hiR = r - 1, loR = r;
        while (hiR > r - 9 && hiR > 0 && !(S[hiR * W + x] >= 0.9)) hiR--;
        while (loR < r + 8 && loR < H - 1 && !(S[loR * W + x] <= 0.1)) loR++;
        const fade = loR - hiR, reach = fade <= 2 ? 0 : clamp(Math.ceil(fade / 2), 2, 3), sigma = Math.max(1.5, fade);
        const step = (q) => { const up = mean(x, q - 3, q - 1), dn = mean(x, q, q + 2); return Math.hypot(up[0] - dn[0], 0.6 * (up[1] - dn[1])); };
        let best = -1, bestW = 0;
        for (let q = Math.max(r0 + 3, Math.round(yy) - reach); reach && q <= Math.min(r1 - 3, Math.round(yy) + reach); q++) {
          const d = step(q), wgt = d * Math.exp(-0.5 * ((q - yy) / sigma) ** 2);
          if (d >= 6 && wgt > bestW) { bestW = wgt; best = q; }
        }
        if (best >= 0) {
          const d0 = step(best - 1), d1 = step(best), d2 = step(best + 1), den = d0 - 2 * d1 + d2;
          yy = best + (den < 0 ? clamp((0.5 * (d0 - d2)) / den, -0.5, 0.5) : 0);
        }
        y[x] = cy[x * K] = yy;
        score[x] = cs[x * K] = clamp(far ? 0.8 * Math.min(a, solid) : Math.min(a, l), 0, 1);
        // and above it, the top of something the model took for sky: mountains far off in haze, pale against the
        // sky, whose foot the model saw. An edge in the picture itself (as clear as FAINT.minStep), set apart
        // from the one below by a dip, within FAINT.upDeg: the highest such, and the clearest if another — as
        // candidates, which the match takes where they fit the terrain (the line stays the model's)
        if (K > 1) {
          const top = Math.max(r0 + 3, Math.round(yy - FAINT.upDeg * ppd)), found = [];
          let low = Infinity;                                   // the least step between the line and row q
          const hazy = (q) => {
            const sky0 = mean(x, q - 4, q - 1), band = mean(x, q, q + 3);
            if (band[0] - sky0[0] > -FAINT.darker || band[1] - sky0[1] < FAINT.bluer) return false;
            for (let y = q + 2; y <= Math.round(yy) - 3; y++) if (mean(x, y, y + 2)[0] - sky0[0] > -FAINT.gap) return false;
            return true;
          };
          for (let q = Math.round(yy) - 2; q >= top; q--) {
            const d = step(q), up = step(q - 1), dn = step(q + 1);
            if (d >= FAINT.minStep && d >= up && d > dn && low < FAINT.dip * d && hazy(q)) found.push({ q, d, up, dn });
            low = Math.min(low, d);
          }
          if (found.length) {
            const pick = [found[found.length - 1]];               // the highest
            const clear = found.reduce((b, f) => (f.d > b.d ? f : b));
            if (clear !== pick[0] && K > 2) pick.push(clear);
            pick.forEach((f, j) => {
              const den = f.up - 2 * f.d + f.dn;
              cy[x * K + 1 + j] = f.q + (den < 0 ? clamp((0.5 * (f.up - f.dn)) / den, -0.5, 0.5) : 0);
              cs[x * K + 1 + j] = 0.6 * score[x];
            });
          }
        }
        break;
      }
    }
  } else {
    const map = edgeMap(img, r0, r1, { snowFoot: false });
    for (let x = 0; x < W; x++) {
      let j = 0;
      for (let k = 0; k < map.nb && j < K; k++) {
        if (map.E[k * W + x] < theta) continue;
        const b = map.b0 + k;                            // the boundary between rows b and b + 1
        const up = mean(x, b - 10, b - 2), dn = mean(x, b + 3, b + 14);
        if (Math.hypot(up[0] - dn[0], 0.6 * (up[1] - dn[1])) < landDev) continue;   // the sky goes on below
        let kb = k;                                      // the strongest step within a few rows
        for (let q = k + 1; q <= Math.min(map.nb - 1, k + 3); q++) if (map.E[q * W + x] > map.E[kb * W + x]) kb = q;
        if (j && map.E[kb * W + x] < thetaBelow) continue;   // below the first, only clear steps: a ridge under cloud is one
        // to a fraction of a row (a parabola through the step and its neighbours)
        const e0 = kb > 0 ? map.E[(kb - 1) * W + x] : 0, e1 = map.E[kb * W + x], e2 = kb + 1 < map.nb ? map.E[(kb + 1) * W + x] : 0;
        const den = e0 - 2 * e1 + e2;
        cy[x * K + j] = map.b0 + kb + 1 + (den < 0 ? clamp((0.5 * (e0 - e2)) / den, -0.5, 0.5) : 0);
        cs[x * K + j] = e1;
        j++;
        // the next candidate below the end of this edge (a cloud's soft top is one edge, however many rows)
        k = kb;
        while (k + 1 < map.nb && map.E[(k + 1) * W + x] >= theta) k++;
        k += 3;
      }
      y[x] = cy[x * K]; score[x] = cs[x * K];
    }
  }
  // Trees or land: trees zigzag, and are dark below; land runs smoothly, even a steep or
  // rugged ridge, over a few columns. How far the line strays from a straight line
  // through its 9 nearest columns tells them apart (land: under ½ row; trees: over 1).
  // (The model's line is land by its own word: trees are near, and give none.)
  const tree = new Uint8Array(W);
  for (let x = 0; x < W && !M; x++) {
    if (!Number.isFinite(y[x])) continue;
    let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
    for (let d = -4; d <= 4; d++) {
      const v = y[x + d];
      if (Number.isFinite(v)) { sx += d; sy += v; sxx += d * d; sxy += d * v; n++; }
    }
    if (n < 5) continue;
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx), at0 = (sy - slope * sx) / n;
    let dev = 0;
    for (let d = -4; d <= 4; d++) { const v = y[x + d]; if (Number.isFinite(v)) dev += Math.min(12, Math.abs(v - at0 - slope * d)); }
    dev /= n;
    const r = Math.round(y[x]);
    const dark = mean(x, r + 2, r + 10)[0] < 0.6 * mean(x, r - 10, r - 2)[0];
    tree[x] = dev > 1.1 || (dark && dev > 0.6) ? 1 : 0;
  }
  return { y, tree, score, cand: { k: K, y: cy, score: cs } };
}

/**
 * The line as matched: in each column, of skyLine's candidates the one
 * nearest rowAt(x) — the drawn skyline at the answer so far — within
 * maxRows (none there if none is that near); trees keep their top, and a
 * column with nothing drawn keeps the first step. Same shape as skyLine's
 * result (without candidates).
 */
export function pickLine(line, rowAt, maxRows) {
  const W = line.y.length, K = line.cand?.k ?? 1, cy = line.cand?.y ?? line.y, cs = line.cand?.score ?? line.score;
  const y = new Float32Array(W).fill(NaN), score = new Float32Array(W), tree = new Uint8Array(W);
  for (let x = 0; x < W; x++) {
    if (!Number.isFinite(line.y[x])) continue;
    const p = rowAt(x);
    if (line.tree[x] || !Number.isFinite(p)) { y[x] = line.y[x]; score[x] = line.score[x]; tree[x] = line.tree[x]; continue; }
    let bj = -1, bd = maxRows;
    for (let j = 0; j < K; j++) {
      const v = cy[x * K + j];
      if (Number.isFinite(v) && Math.abs(v - p) <= bd) { bd = Math.abs(v - p); bj = j; }
    }
    if (bj >= 0) { y[x] = cy[x * K + bj]; score[x] = cs[x * K + bj]; }
  }
  return { y, tree, score };
}

/**
 * Fit the drawn world to the line the camera sees, like a puzzle piece to
 * its gap. obs: { az, el, tree, cand? } — for each column where the line was
 * found, the bearing and elevation (degrees) the camera says it lies at, and
 * 1 where it is trees; cand: { k, az, el }, the bearing and elevation of
 * each of skyLine's candidates (column i's j-th at i·k + j, the 0th the line
 * itself): a column counts by whichever fits (trees by their top alone).
 * profiles: the candidate skylines, [{ id, at(az) → el, dist(az) → metres
 * or weight(az) → 0–1, bias }] — the full one, and nearer ones for haze
 * (bias: a small extra cost, so the full skyline wins a tie). Each column
 * counts by how far the skyline under it is (distWeight): a near hill drawn
 * a degree out, as a few metres of GPS error leave it, hardly moves the
 * answer the far ridges give.
 *
 * Every turn within ±yawRange (in `step`s) and the tilt that best lays the
 * land on the skyline (within ±pitchRange: where the most land agrees, then
 * the mean of what lies near it) are tried. The score is how much
 * of the land lies on the skyline — each column counts fully at no distance,
 * less as it lies further off, nothing beyond kernDeg: a cloud bank or a
 * mast taken for land is simply not counted — less how much of it is trees
 * the skyline would stand above by more than treeTolDeg (the terrain would
 * show there; trees may hide terrain, never the other way round).
 *
 * Returns { yawDeg, pitchDeg, score, rival, distinct, coverage, land, shape,
 * profile } — the true bearing of what the camera sees is its bearing +
 * yawDeg, the true elevation its elevation + pitchDeg; score 0–1; distinct
 * the best score outside the best one's own hill of scores over the best
 * (lower: more distinct), rivalYawDeg where that is; width how many degrees that hill spans within 10%
 * of the best (how well the turn is pinned down);
 * coverage the share of land within 0.5° of the skyline; shape how much the
 * skyline rises and falls there (a flat one cannot tell turns apart); peaks
 * the other peaks of their own, best first (at most three, each 2° or more
 * from the others: { yawDeg, pitchDeg, score, profile }), for checking more
 * closely when the best does not stand out (a skyline elsewhere can look
 * alike at a glance). Null
 * with too little land to go on.
 */
export function puzzleMatch(obs, profiles, { yawRange = 45, pitchRange = 4, step = 0.25, kernDeg = 0.4, treeTolDeg = 0.3, treeWeight = 0.5, columns = 160 } = {}) {
  // the line's columns and their candidates, bearings made continuous (no jump at north)
  const K = obs.cand?.k ?? 1, cAz = obs.cand?.az ?? obs.az, cEl = obs.cand?.el ?? obs.el;
  // (about `columns` of them, evenly: more add time, not certainty, at a fraction of the kernel apart)
  const every = Math.max(1, Math.round(obs.az.length / columns));
  const idx = [];
  for (let i = 0; i < obs.az.length; i += every) if (Number.isFinite(obs.az[i]) && Number.isFinite(obs.el[i])) idx.push(i);
  let nLand = 0;
  for (const i of idx) if (!obs.tree[i]) nLand++;
  if (nLand < 8) return null;
  const n = idx.length;
  const az = new Float64Array(n * K).fill(NaN), el = new Float64Array(n * K).fill(NaN), tr = new Uint8Array(n);
  let azLo = Infinity, azHi = -Infinity, prev = null;
  for (let k = 0; k < n; k++) {
    const i = idx[k];
    tr[k] = obs.tree[i];
    let a0 = obs.az[i];
    if (prev != null) { while (a0 - prev > 180) a0 -= 360; while (a0 - prev < -180) a0 += 360; }
    prev = a0;
    for (let j = 0; j < (tr[k] ? 1 : K); j++) {          // trees: the top alone (nothing shows through them)
      const a = j ? cAz[i * K + j] : obs.az[i], e = j ? cEl[i * K + j] : obs.el[i];
      if (!Number.isFinite(a) || !Number.isFinite(e)) continue;
      let u = a;
      while (u - a0 > 180) u -= 360;
      while (u - a0 < -180) u += 360;
      az[k * K + j] = u; el[k * K + j] = e;
      azLo = Math.min(azLo, u); azHi = Math.max(azHi, u);
    }
  }
  // each skyline as a table every fifth of a step over the bearings the search can reach
  const SUB = 5, RES = step / SUB, t0 = azLo - yawRange - 1, nt = Math.ceil((azHi - azLo + 2 * yawRange + 2) / RES) + 2;
  const tables = profiles.map(p => {
    const t = new Float32Array(nt);
    for (let j = 0; j < nt; j++) t[j] = p.at(t0 + j * RES);
    return t;
  });
  // and how much each bearing counts (1 where the skyline's distance is not known)
  const wtables = profiles.map(p => {
    const wOf = p.weight ?? (p.dist ? (az) => distWeight(p.dist(az)) : null);
    if (!wOf) return null;
    const t = new Float32Array(nt);
    for (let j = 0; j < nt; j++) { const v = wOf(t0 + j * RES); t[j] = Number.isFinite(v) && v > 0 ? v : 1; }
    return t;
  });
  const look = (t, a) => {
    const f = (a - t0) / RES, j = Math.floor(f), u = f - j;
    return t[j] + (t[j + 1] - t[j]) * u;
  };
  // each candidate's place in the tables at no turn: a turn of si steps moves it si·SUB entries on
  const j0 = new Int32Array(n * K), fu = new Float64Array(n * K);
  for (let q = 0; q < n * K; q++) {
    if (el[q] !== el[q]) { j0[q] = -1; continue; }
    const f = (az[q] - t0) / RES;
    j0[q] = Math.floor(f); fu[q] = f - j0[q];
  }
  const r = new Float64Array(n * K);
  // the tilt is found where the most land agrees: residuals binned every 0.1°, smoothed over ±kernDeg
  const BIN = 0.1, lo = -(pitchRange + 2 * kernDeg), NB = Math.ceil((2 * -lo) / BIN) + 1, hw = Math.max(1, Math.round(kernDeg / BIN));
  // the triangle smoothing as two running sums over the histogram padded by pw empty bins either side
  const pw = hw + 1, NP = NB + 2 * pw;
  const hist = new Float64Array(NP), S = new Float64Array(NP + 1), B = new Float64Array(NP + 1);
  const cw = new Float64Array(n);                    // each column's weight at the turn being tried
  const nSteps = Math.round(yawRange / step);
  const curve = new Float64Array(2 * nSteps + 1).fill(-Infinity);  // the best score at each turn, any skyline
  const curveP = new Float64Array(2 * nSteps + 1), curveI = new Int16Array(2 * nSteps + 1);   // its tilt and skyline
  let best = null;
  for (let pi = 0; pi < profiles.length; pi++) {
    const t = tables[pi], wt = wtables[pi], bias = profiles[pi].bias ?? 0;
    for (let si = -nSteps; si <= nSteps; si++) {
      const d = si * step, off = si * SUB;
      let m = 0, wAll = 0;
      hist.fill(0);
      for (let k = 0; k < n; k++) {
        const wk = wt ? wt[j0[k * K] + off] ?? 1 : 1;
        cw[k] = wk;
        if (!tr[k]) wAll += wk;
        let known = false;
        for (let j = 0; j < K; j++) {
          const q = k * K + j;
          if (j0[q] < 0) { r[q] = NaN; continue; }   // no candidate
          const jj = j0[q] + off, a = t[jj];
          const v = el[q] - (a + (t[jj + 1] - a) * fu[q]);   // NaN where the skyline is not known
          r[q] = v;
          if (v === v && !tr[k]) {
            known = true;
            const b = Math.round((v - lo) / BIN);
            if (b >= 0 && b < NB) hist[b + pw] += wk;
          }
        }
        if (known) m++;
      }
      if (m < Math.max(8, 0.5 * nLand)) continue;     // too little of the line over known skyline
      // the tilt: where the most land agrees, then the mean of what lies near it (each column by its nearest candidate)
      for (let i = 0; i < NP; i++) S[i + 1] = S[i] + hist[i];
      for (let i = 0; i < NP; i++) B[i + 1] = B[i] + (S[Math.min(NP, i + pw)] - S[i]);
      let bestB = 0, bestV = -1;
      for (let b = 0; b < NB; b++) {
        const v = B[b + pw + 1] - B[b + 1];            // Σ (pw − |q|)·hist[b + q], |q| < pw
        if (v > bestV) { bestV = v; bestB = b; }
      }
      let eps = -(lo + bestB * BIN);
      for (let it = 0; it < 2; it++) {
        let s = 0, c = 0;
        for (let k = 0; k < n; k++) {
          if (tr[k]) continue;
          let bv = 2 * kernDeg, br = NaN;
          for (let j = 0; j < K; j++) { const v = r[k * K + j]; if (v === v && Math.abs(v + eps) < bv) { bv = Math.abs(v + eps); br = v; } }
          if (br === br) { s += cw[k] * br; c += cw[k]; }
        }
        if (c) eps = -s / c;
      }
      if (Math.abs(eps) > pitchRange) continue;
      let on = 0, pen = 0, near = 0;
      for (let k = 0; k < n; k++) {
        if (tr[k]) {
          const e = r[k * K] + eps;
          if (e !== e) continue;                      // unknown there: neither on the line nor against it
          const v = -e - treeTolDeg;                  // the skyline above the tree top by v: it would show
          if (v > 0) pen += cw[k] * treeWeight * Math.min(1, v / (2 * kernDeg));
          continue;
        }
        let o = 0, ae = Infinity;
        for (let j = 0; j < K; j++) {
          const e = r[k * K + j] + eps;
          if (e !== e) continue;
          const q = e / kernDeg;
          if (q * q < 1 && 1 - q * q > o) o = 1 - q * q;
          ae = Math.min(ae, Math.abs(e));
        }
        on += cw[k] * o;
        if (ae < 0.5) near += cw[k];
      }
      // weighed against all the land's weight — but not less than 0.4 a column, so a view of nothing
      // but near hills still has to fit well to count (unweighed, it is the share of the land as before)
      const D = Math.max(wAll, 0.4 * nLand);
      const score = (on - pen) / D - bias;
      const ci = si + nSteps;
      if (score > curve[ci]) { curve[ci] = score; curveP[ci] = eps; curveI[ci] = pi; }
      if (!best || score > best.score) best = { score, yawDeg: d, pitchDeg: eps, coverage: near / D, profile: pi, si };
    }
  }
  if (!best) return null;
  // a part of a step, from the scores either side
  const ci = best.si + nSteps, l = curve[ci - 1], rr = curve[ci + 1];
  if (Number.isFinite(l) && Number.isFinite(rr)) {
    const den = l - 2 * curve[ci] + rr;
    if (den < -1e-12) best.yawDeg += step * clamp(0.5 * (l - rr) / den, -0.5, 0.5);
  }
  // The rival: the best other peak of scores — a turn that scores well with a
  // dip between it and the best (on smooth hills, a turn a little off is
  // nearly as good once the tilt is solved again; that is the same answer,
  // less precisely, which the fine fit after this pins down). Far below the
  // best, the match is distinct.
  let rival = 0, rivalAt = null;
  const others = [];
  for (let j = 1; j < curve.length - 1; j++) {
    const v = curve[j];
    if (!(v > curve[j - 1] && v >= curve[j + 1]) || Math.abs(j - ci) * step <= 2 || !(v > 0)) continue;
    let dip = v;
    for (let q = Math.min(j, ci); q <= Math.max(j, ci); q++) dip = Math.min(dip, curve[q]);
    if (dip >= 0.85 * v) continue;                     // a shoulder of the best, not a peak of its own
    others.push({ yawDeg: (j - nSteps) * step, pitchDeg: curveP[j], score: v, profile: profiles[curveI[j]].id });
    if (v > rival) { rival = v; rivalAt = (j - nSteps) * step; }
  }
  others.sort((a, b) => b.score - a.score);
  const peaks = [];                                    // the best few, each 2° or more from the others kept
  for (const o of others) if (peaks.length < 3 && peaks.every(k => Math.abs(k.yawDeg - o.yawDeg) > 2)) peaks.push(o);
  // how wide the hill is where it scores within 10% of the best: how well the turn is pinned down
  let wl = ci, wh = ci;
  while (wl > 0 && curve[wl - 1] >= 0.9 * curve[ci]) wl--;
  while (wh < curve.length - 1 && curve[wh + 1] >= 0.9 * curve[ci]) wh++;
  const width = (wh - wl) * step;
  // how much the skyline rises and falls under the land (a flat one says nothing about turns)
  const t = tables[best.profile];
  let s1 = 0, s2 = 0, c = 0;
  for (let k = 0; k < n; k++) if (!tr[k]) { const v = look(t, az[k * K] + best.yawDeg); if (v === v) { s1 += v; s2 += v * v; c++; } }
  const shape = c > 1 ? Math.sqrt(Math.max(0, s2 / c - (s1 / c) ** 2)) : 0;
  return {
    yawDeg: best.yawDeg, pitchDeg: best.pitchDeg, score: best.score, rival, rivalYawDeg: rivalAt, width,
    distinct: best.score > 0 ? Math.max(0, rival) / best.score : 1,
    coverage: best.coverage, land: nLand / n, shape, profile: profiles[best.profile].id,
    peaks,
  };
}

/**
 * When the puzzle's best does not stand out: it and the other peaks it found
 * (puzzle.peaks), each fitted precisely — fitAt(candidate) → fitToLine's
 * result with the drawn world turned to { yawDeg, pitchDeg } on that
 * candidate's skyline (profile) — and the one that lays the line on the
 * skyline best taken. A skyline elsewhere can look alike at a glance (a range
 * of like tops 40° round), but not to a pixel: each counts by the puzzle's
 * score times the precise fit's sharpness (fitToLine's sharp). Only fits that
 * hold count (ok, and no more roll than a phone's own sense of level leaves);
 * peaks the precise fit brings to the same turn (within sameDeg) are one
 * answer. Peaks scoring under minRel of the best, or beyond the first `max`,
 * are not tried.
 *
 * Returns { cand, fit, value, distinct, tried } — cand the candidate taken
 * (the puzzle's best when no fit holds), its fit; distinct the best other
 * answer's value over its value (1 when none held); tried: { yawDeg (where
 * its fit put it), score, sharp, value } for each, for showing.
 */
export function choosePuzzle(puzzle, fitAt, { minRel = 0.5, max = 3, sameDeg = 1.5, maxRollDeg = 2.5 } = {}) {
  const cands = [{ yawDeg: puzzle.yawDeg, pitchDeg: puzzle.pitchDeg, score: puzzle.score, profile: puzzle.profile }];
  for (const p of puzzle.peaks ?? []) if (cands.length <= max && p.score >= minRel * puzzle.score) cands.push(p);
  const tried = cands.map((cand) => {
    const fit = fitAt(cand);
    const holds = !!fit?.ok && !(Math.abs(fit.rollDeg ?? 0) > maxRollDeg);
    // the true bearing is the seen one + the candidate's turn, less the fit's own turn of the drawn world
    const at = cand.yawDeg - (Number.isFinite(fit?.yawDeg) ? fit.yawDeg : 0);
    return { cand, fit, at, value: holds ? cand.score * (fit.sharp ?? 0) : 0 };
  });
  let top = tried[0];
  for (const t of tried) if (t.value > top.value) top = t;
  let rival = 0;
  for (const t of tried) if (t !== top && Math.abs(t.at - top.at) > sameDeg && t.value > rival) rival = t.value;
  return {
    cand: top.cand, fit: top.fit, value: top.value,
    distinct: top.value > 0 ? rival / top.value : 1,
    tried: tried.map(t => ({ yawDeg: Math.round(t.at * 100) / 100, score: Math.round(t.cand.score * 1000) / 1000,
      sharp: Math.round((t.fit?.sharp ?? 0) * 1000) / 1000, value: Math.round(t.value * 1000) / 1000 })),
  };
}

/**
 * The best of the puzzle's answers at several scales: results [{ s, m }] —
 * m, puzzleMatch's answer with the drawn world s times as wide (the field
 * of view's tangent times s; null where too little land showed). For the
 * search all the way round, and over the scale, when nothing fits near.
 *
 * It counts only when it beats every other turn at every scale clearly: the
 * rival is the best score found anywhere else — another turn at its own
 * scale (puzzleMatch's rival), or another scale's best when that lies at a
 * different turn. A scale off moves the best turn a little too (the land
 * seen off-centre is drawn too far out or in): spanDeg (half the picture's
 * width, in degrees) times the scales' log-ratio, plus sameDeg, is still the
 * same answer. Round a whole circle a skyline
 * has more chances to look like itself (both ways along a fjord), so the
 * bar is higher than near the compass. The scale is refined between the
 * steps tried from the scores either side (where those fit the same turn),
 * and a tie goes to the scale nearest 1 (the lines as they are).
 *
 * Returns { ok, s, yawDeg, pitchDeg, score, distinct, rivalYawDeg, rivalS
 * (the rival's scale), at (the scale tried that won), reason } — reason
 * 'covered' (no land to go on), 'weak' or 'ambiguous' when not ok.
 */
export function pickScaled(results, { minScore = 0.65, maxDistinct = 0.7, sameDeg = 3, spanDeg = 20 } = {}) {
  const got = results.filter(r => r.m && Number.isFinite(r.m.score));
  if (!got.length) return { ok: false, reason: 'covered' };
  const adj = (r) => r.m.score - 0.1 * Math.abs(Math.log(r.s));
  let best = got[0];
  for (const r of got) if (adj(r) > adj(best)) best = r;
  const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
  const same = (r) => apart(r.m.yawDeg, best.m.yawDeg) < sameDeg + spanDeg * Math.abs(Math.log(r.s / best.s));
  let rival = Math.max(0, best.m.rival ?? 0), rivalYawDeg = best.m.rivalYawDeg ?? null, rivalS = best.s;
  for (const r of got) {
    if (r === best) continue;
    const elsewhere = !same(r);
    const v = elsewhere ? r.m.score : (r.m.rival ?? 0);
    if (v > rival) { rival = v; rivalYawDeg = elsewhere ? r.m.yawDeg : r.m.rivalYawDeg ?? null; rivalS = r.s; }
  }
  const score = best.m.score;
  const distinct = score > 0 ? rival / score : 1;
  // the scale between the steps: a parabola through the best and its neighbours (in log scale) where they agree on the turn
  const byS = [...got].sort((a, b) => a.s - b.s);
  const i = byS.indexOf(best);
  let sBest = best.s;
  const lo = byS[i - 1], hi = byS[i + 1];
  if (lo && hi && same(lo) && same(hi)) {
    const x0 = Math.log(lo.s), x1 = Math.log(best.s), x2 = Math.log(hi.s);
    const y0 = lo.m.score, y1 = score, y2 = hi.m.score;
    const den = (x0 - x1) * (x0 - x2) * (x1 - x2);
    const A = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / den;
    const B = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / den;
    if (A < 0) sBest = Math.exp(clamp(-B / (2 * A), x0, x2));
  }
  const out = { s: sBest, at: best.s, yawDeg: best.m.yawDeg, pitchDeg: best.m.pitchDeg, score, distinct, rivalYawDeg, rivalS };
  if (score < minScore) return { ok: false, reason: 'weak', ...out };
  if (distinct > maxDistinct) return { ok: false, reason: 'ambiguous', ...out };
  return { ok: true, ...out };
}

/**
 * The precise step after the puzzle (and, once locked, on its own): fit
 * turn, tilt and roll of the drawn skyline — pred, as drawn at the answer so
 * far — to the land of the found line (skyLine's result), and say whether
 * to trust it. First a small puzzle of its own over ±maxShiftDeg, a tenth of
 * a degree a step, each column by whichever of its candidates fits — so a
 * start a few degrees out does not take a cloud's base for the ridge; then,
 * in each column, the candidate nearest the drawn skyline placed there
 * (pickLine: the line as matched); then turn, tilt and roll fitted to that,
 * robustly, trees left out. featureless: the skyline was already found too
 * flat to tell turns by (it also measures that itself: the drawn skyline's
 * rise and fall where the land is). Returns { ok, yawOk, reason, yawDeg, pitchDeg,
 * rollDeg, sigmaYawDeg, sigmaPitchDeg, rmsDeg, coverage, support, distinct,
 * sharp, inliers (columns within 0.45°), y, conf } — turn the drawn world by yawDeg (manualYaw += yawDeg) and tilt
 * it by pitchDeg; ok: the tilt can be trusted, yawOk: the turn too — and the
 * line as matched (matched) for showing.
 *
 * full: { cy, sigmaPosM, sigmaUpM, sigmaZoom } — with pred.geo, fit the
 * zoom and where you stand too (fitPoseFull; cy: the picture's middle row);
 * the answer then also has { z, E, N, U, sigmaZoom, sigmaPosM, sigmaUpM }.
 */
export function fitToLine(line, pred, ppd, { maxShiftDeg = 3, featureless = false, full = null } = {}) {
  const W = line.y.length;
  let have = 0, land = 0;
  for (let x = 0; x < W; x++) {
    if (!Number.isFinite(pred.at(x))) continue;
    have++;
    if (Number.isFinite(line.y[x]) && !line.tree[x]) land++;
  }
  const fail = (reason, extra = {}) => ({ ok: false, yawOk: false, reason, support: have ? land / have : 0, ...extra });
  if (have < W * 0.3) return fail('no-skyline');
  if (land < Math.max(12, 0.2 * have)) return fail('covered');     // trees, fog or cloud hide the land
  // the small puzzle, in the picture's own terms: a column is a bearing of x/ppd, a row an elevation of −y/ppd
  const K = line.cand?.k ?? 1, cy = line.cand?.y ?? line.y;
  const obs = { az: new Float32Array(W), el: new Float32Array(W), tree: line.tree,
    cand: { k: K, az: new Float32Array(W * K), el: new Float32Array(W * K) } };
  for (let x = 0; x < W; x++) {
    obs.az[x] = x / ppd;
    obs.el[x] = Number.isFinite(line.y[x]) ? -line.y[x] / ppd : NaN;
    for (let j = 0; j < K; j++) { obs.cand.az[x * K + j] = x / ppd; obs.cand.el[x * K + j] = -cy[x * K + j] / ppd; }
  }
  const m = puzzleMatch(obs, [{ id: 'drawn', at: (a) => -pred.at(a * ppd) / ppd, weight: (a) => pred.weight(a * ppd) }],
    { yawRange: maxShiftDeg, pitchRange: maxShiftDeg + 0.5, step: 0.1, columns: W });
  if (!m || m.score < 0.2) return fail('covered', { distinct: m?.distinct ?? 1 });
  // drawn at (s, p, q), the drawn skyline lies at pred(x − s) + p + q·(x − cx): pick the line
  // there and fit it, twice — the second time picked at the first fit, roll and all, more closely
  const s0 = -m.yawDeg * ppd, p0 = m.pitchDeg * ppd, cx = (W - 1) / 2;
  const useFull = !!(full && pred.geo);
  let fit = { s: s0, p: p0, q: 0 }, matched = null, y = null, conf = null;
  let rowAt = (x) => pred.at(x - s0) + p0;
  for (const win of [1.5, 0.6]) {
    const f0 = fit;
    matched = pickLine(line, rowAt, win * ppd);
    y = new Float32Array(W).fill(NaN); conf = new Float32Array(W);
    for (let x = 0; x < W; x++) if (Number.isFinite(matched.y[x]) && !matched.tree[x] && Number.isFinite(pred.at(x))) { y[x] = matched.y[x]; conf[x] = matched.score[x]; }
    fit = useFull ? fitPoseFull(y, conf, pred, ppd, f0.s, f0.p, { ...full, q0: f0.q ?? 0 })
      : fitPose(y, conf, pred, ppd, f0.s, f0.p, { iters: 10 });
    if (!fit) return fail('noisy', { matched, distinct: m.distinct });
    const fs = fit;
    rowAt = fs.rowAt ?? ((x) => pred.at(x - fs.s) + fs.p + fs.q * (x - cx));
  }
  const ok = fit.coverage >= 0.35 && fit.rmsDeg <= 0.45 && Math.abs(fit.p) / ppd <= maxShiftDeg + 0.5;
  // sure of the turn: that small puzzle's answer stood out within reach, and the fit stayed in its hill
  // (it may move a little from it: the fit turns the roll too, which the puzzle does not) — and needed
  // no more roll than a phone's own sense of level leaves (more: it has matched something else)
  const rollDeg = Math.atan(fit.q) * RAD;
  const tipped = Math.abs(rollDeg) > 2.5;
  // too flat to tell turns by (a sea horizon, a far low coast: under a fifth of a degree of rise and fall where
  // the land is) — whoever calls; a clean picture of one fits its small wobbles at whatever turn
  const flat = featureless || !(m.shape >= 0.2);
  const yawOk = ok && !flat && !tipped && Math.abs(fit.s) / ppd <= maxShiftDeg && fit.sigmaYawDeg <= 0.35 &&
    m.distinct <= 0.8 && Math.abs(fit.s - s0) < 1.5 * ppd;
  const reason = !ok ? (fit.coverage < 0.35 ? 'covered' : 'noisy')
    : !yawOk ? (flat || fit.sigmaYawDeg > 0.35 ? 'featureless' : tipped ? 'noisy' : m.distinct > 0.8 ? 'ambiguous' : 'edge') : null;
  return {
    ok, yawOk, reason,
    yawDeg: fit.s / ppd, pitchDeg: fit.p / ppd, rollDeg,
    sigmaYawDeg: fit.sigmaYawDeg, sigmaPitchDeg: fit.sigmaPitchDeg,
    rmsDeg: fit.rmsDeg, coverage: fit.coverage, support: land / have, distinct: m.distinct,
    sharp: land ? Math.min(1, (fit.sharpSum ?? 0) / land) : 0, inliers: fit.inliers ?? 0,
    // what the fit went by, for refining it further (outlines.js): the drawn skyline and the whole pose
    y, conf, matched, pred,
    pose: { s: fit.s, p: fit.p, q: fit.q, E: fit.E ?? 0, N: fit.N ?? 0, U: fit.U ?? 0, z: fit.z ?? 1, cy: useFull ? full.cy : null, full: useFull },
    ...(useFull ? { z: fit.z, E: fit.E, N: fit.N, U: fit.U, sigmaZoom: fit.sigmaZoom, sigmaPosM: fit.sigmaPosM, sigmaUpM: fit.sigmaUpM,
      zoomVif: fit.zoomVif, nearCols: fit.nearCols, farCols: fit.farCols } : {}),
  };
}

