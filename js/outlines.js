// ---------------------------------------------------------------------------
// The terrain's inner outlines, matched in the camera's picture.
//
// Align fits the line where the sky meets the land: the skyline. The terrain
// knows more outlines than that — wherever a nearer ridge stands in front of
// farther land (horizon.js finds them along every ray and links them into
// `ridges`), and the camera sees most of them as edges too: the land behind
// is farther, hazier, bluer. Where the skyline alone pins the turn down
// loosely (low, smooth, partly hidden), their shapes add to it.
//
// They only sharpen a fit the skyline already made — looked for within half
// a degree of where that fit puts them — and count for less than the
// skyline: trees, houses, shadows and snow lines make edges too, so an
// outline counts only when most of it is found, on a clear edge of the
// picture's own, in its predicted shape. Each outline may sit a little
// higher or lower than drawn (a few metres of terrain height or of where you
// stand move a ridge 2 km off by a fifth of a degree), so each gets its own
// height in the fit: an outline tells the turn by its shape, never the tilt.
// Where you stand is known to a few metres only, and that moves a near
// outline sideways more than a far one, the skyline hardly: so the fit may
// move where you stand too, within how surely GPS places you — then outlines
// at different distances that moved by different amounts tell where you
// stand, and only what they agree on turns the view. None nearer than
// minDistM is used.
// ---------------------------------------------------------------------------

import { distWeight, invertN, predicted } from './skyfinder.js';
import { dirFromAzEl } from './geo.js';

const RAD = 180 / Math.PI;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** How the outlines are matched, and what makes them sure enough to use. */
export const OUTLINE = {
  minDistM: 1200,     // nearer land: a few metres of GPS turn it too much
  winDeg: 0.5,        // the picture's edge is looked for this far either side of where the fit puts an outline
  belowDeg: 0.3,      // and only where the outline lies this far under the skyline seen (not the skyline's own edge)
  minStep: 14,        // how clear an edge must be (brightness and colour, as the skyline finder measures it)
  weight: 0.5,        // an outline's column against one of the skyline's
  inDeg: 0.15,        // on the outline: this close after the fit
  curveOn: 8,         // an outline counts with this many columns on it,
  curveFound: 0.65,   // most of the edges found near it on it,
  curveTried: 0.35,   // and a fair share of it found at all
  minOn: 14,          // all the outlines that count, together
  maxMoveDeg: 0.5,    // they may move the skyline's fit this far, no more
  maxLossCov: 0.03,   // and cost the skyline no more than this of its fit
};

/** A direction (azimuth, elevation, degrees) in a view vw × vh at focal, pointing as basis — as the renderer projects (projectDir). */
function project(basis, focal, vw, vh, az, el) {
  const d = dirFromAzEl(az, el);
  const z = d.x * basis.f.x + d.y * basis.f.y + d.z * basis.f.z;
  if (z <= 0.05) return null;
  const x = vw / 2 + (focal * (d.x * basis.r.x + d.y * basis.r.y + d.z * basis.r.z)) / z;
  const y = vh / 2 - (focal * (d.x * basis.u.x + d.y * basis.u.y + d.z * basis.u.z)) / z;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

/**
 * The outlines (horizon.ridges: [{ pts: [{ az, angle, dist }] }]) as curves in a picture W wide of a view
 * (vw × vh CSS px at focal, pointing as basis): each ridge at least minDistM (and at most maxDistM) away, laid
 * into the columns from −ext to W + ext the way align.drawnRows lays the skyline — so a curve and the drawn
 * skyline go into the same fit. Each is skyfinder.predicted(rows, weight, ext, geo), weighed by distance.
 */
export function outlineCurves(ridges, basis, focal, vw, vh, W, ext, { minDistM = OUTLINE.minDistM, maxDistM = Infinity } = {}) {
  const k = W / vw, n = W + 2 * ext, out = [];
  for (const ridge of ridges ?? []) {
    const y = new Float32Array(n).fill(NaN), w = new Float32Array(n);
    const gd = new Float32Array(n).fill(NaN), gaz = new Float32Array(n).fill(NaN), gel = new Float32Array(n).fill(NaN);
    let any = 0, prev = null;
    for (const q of ridge.pts) {
      const p = q.dist >= minDistM && q.dist <= maxDistM ? project(basis, focal, vw, vh, q.az, q.angle) : null;
      const cur = p ? { x: p.x * k + ext, y: p.y * k, d: q.dist, az: q.az, el: q.angle } : null;
      if (cur && prev && Math.abs(cur.x - prev.x) <= 8) {
        const [a, b] = cur.x < prev.x ? [cur, prev] : [prev, cur];
        const dAz = ((b.az - a.az + 540) % 360) - 180;
        for (let c = Math.max(0, Math.ceil(a.x)); c <= Math.min(n - 1, Math.floor(b.x)); c++) {
          const t = b.x === a.x ? 0 : (c - a.x) / (b.x - a.x);
          y[c] = a.y + (b.y - a.y) * t;
          gd[c] = a.d + (b.d - a.d) * t; gaz[c] = a.az + dAz * t; gel[c] = a.el + (b.el - a.el) * t;
          w[c] = distWeight(gd[c]);
          any++;
        }
      }
      prev = cur;
    }
    if (any >= 3) out.push(predicted(y, w, ext, { d: gd, az: gaz, el: gel }));
  }
  return out;
}

/**
 * The picture's own edge nearest row r in column x, within win rows (none above row `top`): the change in
 * brightness and colour from the three rows above to the three below — as the skyline finder measures it, the
 * boundary between rows q − 1 and q at q — that tops its neighbours and is as clear as minStep; its row to a
 * fraction (a parabola through its neighbours), or NaN.
 */
export function edgeRow(img, x, r, win, minStep = OUTLINE.minStep, top = 0) {
  const { width: W, height: H, data } = img;
  const lum = (q) => { const i = (q * W + x) * 4; return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]; };
  const col = (q) => { const i = (q * W + x) * 4; return data[i + 2] - data[i]; };
  const step = (q) => {
    if (q < 3 || q + 3 > H) return 0;
    let lu = 0, ld = 0, cu = 0, cd = 0;
    for (let j = 1; j <= 3; j++) { lu += lum(q - j); cu += col(q - j); ld += lum(q + j - 1); cd += col(q + j - 1); }
    return Math.hypot((lu - ld) / 3, (0.6 * (cu - cd)) / 3);
  };
  const lo = Math.max(4, Math.ceil(top), Math.floor(r - win)), hi = Math.min(H - 4, Math.ceil(r + win));
  let best = -1, bd = 0, bu = 0, bn = 0, bDist = Infinity;
  for (let q = lo; q <= hi; q++) {
    const d = step(q);
    if (d < minStep) continue;
    const up = step(q - 1), dn = step(q + 1);
    if (!(d >= up && d > dn)) continue;
    // of two clear edges the stronger, and of two as strong the nearer
    const dist = Math.abs(q - r);
    if (d > bd * 1.25 || (d >= bd / 1.25 && dist < bDist)) { best = q; bd = d; bu = up; bn = dn; bDist = dist; }
  }
  if (best < 0) return NaN;
  const den = bu - 2 * bd + bn;
  return best + (den < 0 ? clamp((0.5 * (bu - bn)) / den, -0.5, 0.5) : 0);
}

/**
 * Where a drawn line (the skyline's pred, or an outline curve) lands in picture column x for the pose
 * P = [s, p, q, E, N, U, z] — skyfinder.fitPoseFull's model: turned by s, tilted by p, rolled by q, zoomed by z
 * about row cy, and moved by where you stand (E, N, U metres) as far as each point's distance makes it. With
 * J, its derivatives for s, p, q, E and N. NaN where the line does not reach.
 */
export function poseRow(src, x, P, cx, cy, kap, J = null) {
  const [s, p, q, E, N, U, z] = P;
  const u = cx + (x - cx) / z - s;
  let dx = 0, dy = 0, kd = 0, ca = 0, sa = 0, te = 0;
  const g = src.geo;
  if (g && (E || N || U || J)) {
    // the point that lands here came from dx further back: its factors from there (twice, as dx depends on them)
    for (let k = 0; k < 2; k++) {
      const gi = Math.round(u - dx + src.ext);
      const d = gi >= 0 && gi < g.d.length ? g.d[gi] : NaN, a = gi >= 0 && gi < g.d.length ? g.az[gi] : NaN;
      if (!Number.isFinite(d) || !Number.isFinite(a)) { kd = 0; dx = 0; dy = 0; break; }
      kd = kap / Math.max(d, 30); ca = Math.cos(a / RAD); sa = Math.sin(a / RAD);
      te = Number.isFinite(g.el[gi]) ? Math.tan(g.el[gi] / RAD) : 0;
      dx = kd * (-E * ca + N * sa);
      dy = kd * (U - (E * sa + N * ca) * te);
    }
  }
  const uu = u - dx, row = src.at(uu);
  if (!Number.isFinite(row)) return NaN;
  if (J) {
    const slope = src.at(uu + 0.5) - src.at(uu - 0.5);
    if (!Number.isFinite(slope)) return NaN;
    J[0] = -z * slope; J[1] = z; J[2] = x - cx;
    J[3] = z * kd * (slope * ca - sa * te);
    J[4] = -z * kd * (slope * sa + ca * te);
  }
  return cy + z * (row + dy + p - cy) + q * (x - cx);
}

const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * A sure fit of the skyline (skyfinder.fitToLine's: its matched rows y and their confidence, the drawn skyline
 * pred it was fitted to and its pose) refined with the outlines (outlineCurves, drawn for the same view): the
 * picture's edge within winDeg of where the fit puts each, in every column where it lies clearly under the
 * skyline seen — on land, if the sky model (`model`: { sky, near } over the picture) says so — then turn, tilt
 * and roll fitted to the skyline and the outlines together, each outline at its own height, and where you
 * stand with them, within how surely GPS places you (`sigmaPosM`, metres; the zoom and your height are kept).
 *
 * Returns { s, p, q, yawDeg, pitchDeg, rollDeg, E, N, on, tried, curves, movedDeg, points: [{ x, y, c }] } — on:
 * the columns on the outlines that count; points: their edges, c which outline — or null when no outline
 * counts, too few columns are on them, or they would move the skyline's fit too far or spoil it (then they
 * disagree, and the skyline's own fit stands).
 */
export function fitWithOutlines(fit, curves, img, ppd, opts = {}) {
  const o = { ...OUTLINE, iters: 6, model: null, sigmaPosM: 5, ...opts };
  if (!fit?.ok || !fit.y || !fit.pose || !fit.pred || !curves?.length) return null;
  const { y: yMeas, conf, pred, pose } = fit;
  const W = yMeas.length, cx = (W - 1) / 2, kap = ppd * RAD, full = !!pose.full;
  const cy = Number.isFinite(pose.cy) ? pose.cy : 0;
  const P0 = [pose.s, pose.p, pose.q ?? 0, pose.E ?? 0, pose.N ?? 0, pose.U ?? 0, pose.z ?? 1];
  const win = Math.max(3, o.winDeg * ppd), below = Math.max(4, o.belowDeg * ppd), dH = 0.3 * ppd;
  // where you stand may move (E, N) only with the terrain's distances known, and as surely as GPS has it
  const posFree = !!pred.geo && curves.every(c => c.geo) && o.sigmaPosM > 0;
  const NP = posFree ? 5 : 3, prior = 1 / Math.max(o.sigmaPosM, 0.5) ** 2, sPx2 = (0.25 * ppd) ** 2;
  const drawnCol = (x, P) => cx + (x - cx) / P[6] - P[0];
  const wSky = (x, P) => (full ? Math.max(0.25, pred.weight(drawnCol(x, P))) : pred.weight(drawnCol(x, P)));
  const M = o.model;
  const onLand = (x, r) => {
    if (!M?.sky) return true;
    const j = Math.min(img.height - 1, Math.round(r) + 2) * W + x;
    return !(M.sky[j] >= 0.5) && !(M.near?.[j] >= 0.5);
  };

  // the edges, found once, where the skyline's fit puts each outline
  const groups = curves.map(() => ({ obs: [], tried: 0 }));
  curves.forEach((c, ci) => {
    for (let x = 0; x < W; x++) {
      const ym = yMeas[x];
      if (!Number.isFinite(ym)) continue;
      const r = poseRow(c, x, P0, cx, cy, kap);
      if (!Number.isFinite(r) || r < ym + below || r > img.height - 5 || !onLand(x, r)) continue;
      groups[ci].tried++;
      const e = edgeRow(img, x, r, win, o.minStep, ym + 4);
      if (Number.isFinite(e)) groups[ci].obs.push({ x, e, w: o.weight * c.weight(drawnCol(x, P0)) });
    }
  });

  const robust = (e, it) => { const ae = Math.abs(e), c = 3.5 * dH; return it < 2 ? (ae <= dH ? 1 : dH / ae) : (ae >= c ? 0 : (1 - (ae / c) ** 2) ** 2); };
  const J = [0, 0, 0, 0, 0];
  /** Each outline's misfits at pose P (edge row − drawn row), and their median: the outline's own height. */
  const misfits = (ci, P) => {
    const c = curves[ci], list = [];
    for (const b of groups[ci].obs) {
      const r = poseRow(c, b.x, P, cx, cy, kap, J);
      if (Number.isFinite(r)) list.push({ b, e: b.e - r, J: J.slice(0, NP) });
    }
    return { list, off: median(list.map(m => m.e)) };
  };
  /** Turn, tilt, roll (and where you stand) from the skyline and the outlines in `use`, each at its own height, from P. */
  const solve = (P, use) => {
    P = P.slice();
    for (let it = 0; it < o.iters; it++) {
      const A = Array.from({ length: NP }, () => new Float64Array(NP)), g = new Float64Array(NP);
      const add = (Jv, e, w) => { for (let a = 0; a < NP; a++) { g[a] += w * Jv[a] * e; for (let b = 0; b < NP; b++) A[a][b] += w * Jv[a] * Jv[b]; } };
      for (let x = 0; x < W; x++) {
        const ym = yMeas[x];
        if (!Number.isFinite(ym)) continue;
        const r = poseRow(pred, x, P, cx, cy, kap, J);
        if (!Number.isFinite(r)) continue;
        const e = ym - r;
        add(J, e, robust(e, it) * wSky(x, P) * (0.25 + conf[x]));
      }
      // an outline at its own height: only how its misfits change along it counts (its mean taken off)
      for (const ci of use) {
        const { list, off } = misfits(ci, P);
        let sw = 0, mE = 0;
        const mJ = new Float64Array(NP);
        for (const m of list) { m.w = robust(m.e - off, it) * m.b.w; sw += m.w; mE += m.w * m.e; for (let a = 0; a < NP; a++) mJ[a] += m.w * m.J[a]; }
        if (!(sw > 0)) continue;
        mE /= sw;
        for (let a = 0; a < NP; a++) mJ[a] /= sw;
        for (const m of list) if (m.w > 0) add(m.J.map((v, a) => v - mJ[a]), m.e - mE, m.w);
      }
      // where you stand: as GPS has it (E = N = 0), to sigmaPosM
      if (posFree) for (const a of [3, 4]) { A[a][a] += sPx2 * prior; g[a] -= sPx2 * prior * P[a]; }
      for (let a = 0; a < NP; a++) A[a][a] += 1e-6;
      const inv = invertN(A);
      if (!inv) return null;
      const d = inv.map(row => row.reduce((t, v, b) => t + v * g[b], 0));
      P[0] += clamp(d[0], -ppd, ppd); P[1] += clamp(d[1], -ppd, ppd); P[2] += clamp(d[2], -0.02, 0.02);
      if (posFree) { P[3] += clamp(d[3], -2 * o.sigmaPosM, 2 * o.sigmaPosM); P[4] += clamp(d[4], -2 * o.sigmaPosM, 2 * o.sigmaPosM); }
      if (Math.abs(d[0]) < 0.01 && Math.abs(d[1]) < 0.01 && (!posFree || (Math.abs(d[3]) < 0.05 && Math.abs(d[4]) < 0.05))) break;
    }
    return P;
  };
  /** Of each outline in `use`: its columns on it at P (within inDeg of it, at its own height). */
  const onAt = (P, use) => use.map((ci) => {
    const { list, off } = misfits(ci, P);
    const on = list.filter(m => Math.abs(m.e - off) <= o.inDeg * ppd);
    return { ci, on, found: list.length, tried: groups[ci].tried, off };
  });
  const counts = (r) => r.on.length >= o.curveOn && r.on.length >= o.curveFound * r.found && r.on.length >= o.curveTried * r.tried;

  const all = groups.map((g, ci) => ci).filter(ci => groups[ci].obs.length >= o.curveOn);
  if (!all.length) return null;
  const P1 = solve(P0, all);
  if (!P1) return null;
  const use = onAt(P1, all).filter(counts).map(r => r.ci);
  if (!use.length) return null;
  const P = solve(P0, use);
  if (!P) return null;
  const res = onAt(P, use).filter(counts);
  const on = res.reduce((n, r) => n + r.on.length, 0);
  if (on < o.minOn) return null;
  const movedDeg = Math.max(Math.abs(P[0] - P0[0]), Math.abs(P[1] - P0[1]), Math.abs((P[2] - P0[2]) * cx)) / ppd;
  if (movedDeg > o.maxMoveDeg) return null;
  // and the skyline still fits as well (its share within 0.45°, as fitToLine counts it)
  const cover = (Pp) => {
    let all2 = 0, inl = 0;
    for (let x = 0; x < W; x++) {
      const r = poseRow(pred, x, Pp, cx, cy, kap);
      if (!Number.isFinite(r)) continue;
      const w = wSky(x, Pp);
      all2 += w;
      if (Number.isFinite(yMeas[x]) && Math.abs(yMeas[x] - r) <= 0.45 * ppd) inl += w;
    }
    return all2 > 0 ? inl / all2 : 0;
  };
  if (cover(P) < cover(P0) - o.maxLossCov) return null;
  return {
    s: P[0], p: P[1], q: P[2], yawDeg: P[0] / ppd, pitchDeg: P[1] / ppd, rollDeg: Math.atan(P[2]) * RAD, E: P[3], N: P[4],
    on, tried: res.reduce((n, r) => n + r.tried, 0), curves: res.length, movedDeg,
    points: res.flatMap((r, c) => r.on.map(m => ({ x: m.b.x, y: m.b.e, c }))),
  };
}
