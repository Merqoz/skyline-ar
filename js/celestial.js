// ---------------------------------------------------------------------------
// The sun and the moon as Align's compass.
//
// Where the sun and the moon are is known exactly for any moment and place
// (sun.js, moon.js). When the camera sees one, the bearing it is seen at
// against the bearing it truly has is the compass's error, with no terrain
// needed — and so it joins the skyline, the inner outlines and the search
// all round as one more measurement in Align (app/autoalign.js), never
// alone: the sky has lamps, windows and bright clouds in it too.
//
// - findDisc: a bright, round, compact blob in the sky where the body should
//   be — within a window as wide as the compass may be out, and as high as
//   the phone's own sense of level allows — clear of the skyline, standing
//   out from what is round it, and the only one there.
// - glow: with the sun low or just under the horizon, the sky over the
//   horizon is brightest toward it — south at midday in the northern winter,
//   south-east in the morning, south-west in the afternoon — and, fainter,
//   in the pink band opposite it. Where the picture shows the brightest part
//   of that glow plainly, the camera points along the sun's line, toward it
//   or away: too loosely to align by, enough to tell a view turned a quarter
//   round from the truth (on the 24th's frames, an 88° wrong correction and
//   a 60° compass error), to refuse a turn that puts the glow across the
//   view, and to choose between two far-apart look-alikes. Toward the sun
//   and away from it look alike in a narrow picture (the 24th's frames
//   facing north fitted the glow as well as those facing south), so both
//   count.
// ---------------------------------------------------------------------------

import { dirFromAzEl } from './geo.js';
import { moonPosition } from './moon.js';
import { sunPosition } from './sun.js';

const RAD = 180 / Math.PI;
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * What makes a blob the sun or the moon. sigmaDeg: how surely its middle is found (bloom and the lens round it);
 * clearDeg: how far over the terrain it must stand to be looked for; minDeg/maxDeg: the blob's width (the disc is
 * half a degree; the camera blooms it); thr/contrast: how bright, and how much brighter than the sky round it.
 */
export const BODY = {
  sun: { sigmaDeg: 0.25, clearDeg: 1.0, minDeg: 0.25, maxDeg: 8, thr: 245, contrast: 25, ringMax: 0.6 },
  moon: { sigmaDeg: 0.18, clearDeg: 0.6, minDeg: 0.2, maxDeg: 3.5, thr: 140, contrast: 60, ringDark: 30 },
};

/** Where the sun or the moon is now from (lat, lon, height m): { kind, az, el (apparent: refraction in), diameter, fraction }. */
export function bodyNow(kind, date, lat, lon, heightM = 0) {
  if (kind === 'moon') {
    const m = moonPosition(date, lat, lon, heightM);
    return { kind, az: m.azimuth, el: m.apparent, diameter: m.diameter, fraction: m.fraction, waxing: m.waxing, limbDeg: m.limbDeg };
  }
  const s = sunPosition(date, lat, lon);
  return { kind: 'sun', az: s.azimuth, el: s.elevation + s.refraction, diameter: 0.53, fraction: 1 };
}

/** A direction (az, el degrees) → picture pixels { x, y } in a picture W wide of a view vw × vh at focal (CSS px), or null behind. */
export function toPicture(basis, focal, vw, vh, W, az, el) {
  const d = dirFromAzEl(az, el), k = W / vw;
  const z = d.x * basis.f.x + d.y * basis.f.y + d.z * basis.f.z;
  if (z <= 0.05) return null;
  return {
    x: (vw / 2 + (focal * (d.x * basis.r.x + d.y * basis.r.y + d.z * basis.r.z)) / z) * k,
    y: (vh / 2 - (focal * (d.x * basis.u.x + d.y * basis.u.y + d.z * basis.u.z)) / z) * k,
  };
}

/** Picture pixels (x, y; pixel centres at +0.5, as the skyline finder's columns) → the direction { az, el, off } (off: from the middle, degrees). */
export function fromPicture(basis, focal, vw, vh, W, x, y) {
  const k = W / vw, X = x / k - vw / 2, Y = vh / 2 - y / k;
  const { f, r, u } = basis;
  const dx = f.x * focal + r.x * X + u.x * Y, dy = f.y * focal + r.y * X + u.y * Y, dz = f.z * focal + r.z * X + u.z * Y;
  return { az: ((Math.atan2(dx, dy) * RAD) + 360) % 360, el: Math.asin(dz / Math.hypot(dx, dy, dz)) * RAD, off: Math.atan(Math.hypot(X, Y) / focal) * RAD };
}

const lumAt = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

/**
 * The sun or the moon in a picture (ImageData-like): the blob of pixels at least as bright as the body's
 * threshold — and `contrast` over the sky's middle brightness round where it should be — seeded within winX of
 * pred.x and winY of pred.y (pixels), grown as far as it goes; kept when as wide as the body can look, round,
 * clear of the picture's edge and above the camera's skyline (line.y per column; the sky model's `mask.sky`
 * where there is no line), and standing out from the ring round it. The nearest strong one is taken if no other
 * is near as strong.
 *
 * `accept(x, y)`, if given, says whether a blob's middle is at the body's height (the window is a pixel band;
 * with the phone held at a slant, the height is checked blob by blob).
 *
 * Returns { found: true, x, y, r, dDeg, peak, bg, thr, n, cands } (x, y: its middle, to a fraction of a pixel; r: its
 * radius in pixels) or { found: false, why } — why: 'outside' (not in the picture), 'bright' (the sky round it
 * as bright as the body: day, haze), 'none', 'ambiguous' (two alike: `alts`, the likeliest few, to choose from),
 * with `cands` the blobs looked at.
 */
export function findDisc(img, { kind = 'sun', pred, winX, winY, ppd, line = null, mask = null, accept = null } = {}) {
  const P = BODY[kind], { width: W, height: H, data } = img;
  const x0 = Math.max(0, Math.floor(pred.x - winX)), x1 = Math.min(W - 1, Math.ceil(pred.x + winX));
  const y0 = Math.max(0, Math.floor(pred.y - winY)), y1 = Math.min(H - 1, Math.ceil(pred.y + winY));
  if (x0 > x1 || y0 > y1) return { found: false, why: 'outside' };
  // the sky's middle brightness in the window
  const sample = [];
  for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) sample.push(lumAt(data, (y * W + x) * 4));
  sample.sort((a, b) => a - b);
  const bg = sample[sample.length >> 1] ?? 0;
  const thr = Math.max(P.thr, bg + P.contrast);
  if (thr > 252) return { found: false, why: 'bright', bg };
  const maxArea = Math.PI * ((P.maxDeg * ppd) / 2) ** 2 * 1.5;
  const seen = new Uint8Array(W * H), cands = [];
  for (let sy = y0; sy <= y1; sy++) {
    for (let sx = x0; sx <= x1; sx++) {
      const s = sy * W + sx;
      if (seen[s] || lumAt(data, s * 4) < thr) continue;
      // grow the blob: 8 neighbours, as far as it goes (giving up past the widest the body can look)
      const stack = [s];
      seen[s] = 1;
      let n = 0, sw = 0, cx = 0, cy = 0, peak = 0, bx0 = sx, bx1 = sx, by0 = sy, by1 = sy, big = false;
      while (stack.length) {
        const q = stack.pop(), qx = q % W, qy = (q - qx) / W, L = lumAt(data, q * 4), w = L - thr + 1;
        n++; sw += w; cx += w * (qx + 0.5); cy += w * (qy + 0.5); if (L > peak) peak = L;
        if (qx < bx0) bx0 = qx; if (qx > bx1) bx1 = qx; if (qy < by0) by0 = qy; if (qy > by1) by1 = qy;
        if (n > maxArea) { big = true; break; }
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = qx + dx, ny = qy + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const t = ny * W + nx;
            if (!seen[t] && lumAt(data, t * 4) >= thr) { seen[t] = 1; stack.push(t); }
          }
        }
      }
      if (big) { cands.push({ why: 'big' }); continue; }
      cx /= sw; cy /= sw;
      const r = Math.sqrt(n / Math.PI), dDeg = (2 * r) / ppd, bw = bx1 - bx0 + 1, bh = by1 - by0 + 1;
      const c = { x: cx, y: cy, r, dDeg, n, peak, bw, bh };
      if (dDeg < P.minDeg || dDeg > P.maxDeg) { c.why = 'size'; cands.push(c); continue; }
      if (Math.max(bw, bh) / Math.min(bw, bh) > 2 || n / (bw * bh) < 0.45) { c.why = 'shape'; cands.push(c); continue; }
      if (bx0 === 0 || by0 === 0 || bx1 === W - 1 || by1 === H - 1) { c.why = 'edge'; cands.push(c); continue; }
      // above the camera's skyline — as it runs either side of the blob: in a dark sky the line finder may take the
      // blob's own lower edge for the skyline — or, without one there, where the sky model sees sky under it
      const col = clamp(Math.round(cx - 0.5), 0, W - 1), side = [], half = Math.max(12, 6 * r);
      for (let x = Math.max(0, Math.floor(cx - half)); x <= Math.min(W - 1, Math.ceil(cx + half)); x++) {
        const v = line?.y?.[x];
        if (Math.abs(x + 0.5 - cx) > 2 * r + 3 && Number.isFinite(v)) side.push(v);
      }
      side.sort((a, b) => a - b);
      const ly = side.length >= 4 ? side[side.length >> 1] : NaN;
      if (Number.isFinite(ly) ? cy + r + 1 > ly : mask?.sky && !(mask.sky[clamp(Math.round(cy + r + 2), 0, H - 1) * W + col] >= 0.5)) { c.why = 'land'; cands.push(c); continue; }
      // standing out from the ring round it: the moon from a darker sky; the sun not in a wide glare as bright as itself
      let rn = 0, rs = 0, rc = 0;
      const ra = 1.6 * r + 2, rb = 2.8 * r + 4;
      for (let y = Math.max(0, Math.floor(cy - rb)); y <= Math.min(H - 1, Math.ceil(cy + rb)); y++) {
        for (let x = Math.max(0, Math.floor(cx - rb)); x <= Math.min(W - 1, Math.ceil(cx + rb)); x++) {
          const dd = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
          if (dd < ra || dd > rb) continue;
          const L = lumAt(data, (y * W + x) * 4);
          rn++; rs += L; if (L >= thr) rc++;
        }
      }
      c.ring = rn ? rs / rn : 0;
      if (kind === 'moon' ? c.ring > thr - P.ringDark : rc / Math.max(1, rn) > P.ringMax) { c.why = 'ring'; cands.push(c); continue; }
      if (accept && !accept(cx, cy)) { c.why = 'height'; cands.push(c); continue; }
      // how strongly it is the body: bright and big within the window, nearer where it should be
      const near = Math.exp(-0.5 * (((cx - pred.x) / Math.max(1, winX)) ** 2 + ((cy - pred.y) / Math.max(1, winY)) ** 2));
      c.score = Math.sqrt(n) * (peak - bg) * (0.5 + near);
      c.ok = true;
      cands.push(c);
    }
  }
  const good = cands.filter(c => c.ok).sort((a, b) => b.score - a.score);
  if (!good.length) return { found: false, why: 'none', bg, thr, cands };
  const [best, next] = good;
  if (next && next.score >= 0.6 * best.score && Math.hypot(next.x - best.x, next.y - best.y) > ppd) {
    const alts = good.slice(0, 3).map(({ x, y, r, dDeg, peak, n }) => ({ x, y, r, dDeg, peak, n }));
    return { found: false, why: 'ambiguous', bg, thr, cands, alts };
  }
  return { found: true, x: best.x, y: best.y, r: best.r, dDeg: best.dDeg, peak: best.peak, bg, thr, n: best.n, ring: best.ring, cands };
}

/**
 * The compass's error from a body seen at picture pixels (x, y) — the picture's camera as `basis` — against where
 * it truly is (body: az, el): { turnDeg (the view turned this far clockwise puts it there), tiltDeg (and this
 * far up), sigmaDeg (how surely: more toward the picture's edges, where lenses bend, and for a big bloom), off }.
 */
export function skyFix(body, x, y, { basis, focal, vw, vh, W, dDeg = 0.5 }) {
  const seen = fromPicture(basis, focal, vw, vh, W, x, y);
  const sigmaDeg = BODY[body.kind].sigmaDeg * (1 + (seen.off / 25) ** 2) + 0.04 * Math.max(0, dDeg - 0.5);
  return { turnDeg: wrap180(body.az - seen.az), tiltDeg: body.el - seen.el, sigmaDeg, off: seen.off, seenAz: seen.az, seenEl: seen.el };
}

// ---- the glow ----------------------------------------------------------------

/**
 * The glow: for a sun from fromEl to toEl degrees; the sky looked at from bandFromDeg to bandToDeg over the
 * skyline; the glow's width; and what makes it plain enough to count — the brightness changing by minContrast
 * across the picture, the glow explaining minR2 of it, its brightest part inside the picture — and how far off
 * the sun's line (or the line opposite) the view may point and still agree with it.
 */
export const GLOW = { fromEl: -8, toEl: 4, bandFromDeg: 0.8, bandToDeg: 6, widthDeg: 50, minContrast: 0.12, minR2: 0.8, agreeDeg: 40 };

/**
 * How bright and how warm the sky is just above the camera's skyline, column by column: a band from
 * bandFromDeg to bandToDeg over the line (where the sky model sees sky, if there is one). Returns
 * { xs, lum, warm } — columns with too little sky are left out.
 */
export function glowProfile(img, line, ppd, { mask = null, step = 2, fromDeg = GLOW.bandFromDeg, toDeg = GLOW.bandToDeg } = {}) {
  const { width: W, height: H, data } = img, xs = [], lum = [], warm = [];
  // where the line has gaps, the nearest row it has
  const rows = Array.from({ length: W }, (_, x) => line?.y?.[x]);
  let last = NaN;
  for (let x = 0; x < W; x++) { if (Number.isFinite(rows[x])) last = rows[x]; else rows[x] = last; }
  last = NaN;
  for (let x = W - 1; x >= 0; x--) { if (Number.isFinite(line?.y?.[x])) last = rows[x]; else if (!Number.isFinite(rows[x])) rows[x] = last; }
  for (let x = 0; x < W; x += step) {
    const ly = rows[x];
    if (!Number.isFinite(ly)) continue;
    const ya = Math.max(0, Math.floor(ly - toDeg * ppd)), yb = Math.min(H - 1, Math.floor(ly - fromDeg * ppd));
    let n = 0, sl = 0, sw = 0;
    for (let y = ya; y <= yb; y++) {
      if (mask?.sky && !(mask.sky[y * W + x] >= 0.5)) continue;
      const i = (y * W + x) * 4;
      sl += lumAt(data, i); sw += data[i] - data[i + 2]; n++;
    }
    if (n < Math.max(3, 0.4 * (yb - ya + 1))) continue;
    xs.push(x); lum.push(sl / n); warm.push(sw / n);
  }
  return { xs, lum, warm };
}

/**
 * How well the glow toward the sun explains a measured profile with the view turned `turnDeg` clockwise:
 * brightness (and warmth) ≈ a + b·exp(−½(Δ/width)²), Δ each column's bearing (azOf(x) + turnDeg) from the sun's,
 * b > 0. Returns { r2, b } (r2 0–1; 0 where the fit wants the glow the other way round).
 */
export function glowAgreement(profile, azOf, sunAz, turnDeg, { widthDeg = GLOW.widthDeg } = {}) {
  const { xs, lum, warm } = profile, n = xs.length;
  if (n < 8) return { r2: 0, b: 0 };
  const g = xs.map(x => Math.exp(-0.5 * (wrap180(azOf(x) + turnDeg - sunAz) / widthDeg) ** 2));
  const fit = (v) => {
    const mg = g.reduce((a, b) => a + b, 0) / n, mv = v.reduce((a, b) => a + b, 0) / n;
    let sgg = 0, sgv = 0, svv = 0;
    for (let i = 0; i < n; i++) { sgg += (g[i] - mg) ** 2; sgv += (g[i] - mg) * (v[i] - mv); svv += (v[i] - mv) ** 2; }
    if (!(sgg > 1e-9) || !(svv > 1e-9)) return { r2: 0, b: 0 };
    const b = sgv / sgg;
    return { r2: b > 0 ? (sgv * sgv) / (sgg * svv) : 0, b };
  };
  const L = fit(lum), Wm = fit(warm);
  return { r2: 0.6 * L.r2 + 0.4 * Wm.r2, b: L.b };
}

/**
 * The glow in a picture, if it says plainly where the sun's line runs: the picture's middle column at bearing
 * `heading` (azOf(x): each column's), its sky's brightness changing by minContrast, the glow fitting minR2 of it
 * with its brightest part inside the picture. Returns { contrast, r2, turnDeg (the view turned this far
 * clockwise puts the brightest part at the sun), headings: [toward the sun, away from it] (where the picture's
 * middle then points), profile } or null.
 */
export function glowCue(img, line, ppd, azOf, sunAz, opts = {}) {
  const o = { ...GLOW, ...opts };
  const profile = glowProfile(img, line, ppd, { ...opts, fromDeg: o.bandFromDeg, toDeg: o.bandToDeg });
  if (profile.xs.length < 8) return null;
  const lo = Math.min(...profile.lum), hi = Math.max(...profile.lum), mean = profile.lum.reduce((a, b) => a + b, 0) / profile.lum.length;
  const contrast = mean > 0 ? (hi - lo) / mean : 0;
  if (contrast < o.minContrast) return null;
  const at = (t) => glowAgreement(profile, azOf, sunAz, t, o);
  let best = { turnDeg: 0, r2: -1 };
  for (let t = -180; t < 180; t += 2) { const a = at(t); if (a.r2 > best.r2) best = { turnDeg: t, r2: a.r2 }; }
  for (let t = best.turnDeg - 2; t <= best.turnDeg + 2; t += 0.5) { const a = at(t); if (a.r2 > best.r2) best = { turnDeg: t, r2: a.r2 }; }
  if (best.r2 < o.minR2) return null;
  // its brightest part inside the picture, not off one side (a slope alone puts the sun anywhere past it)
  const xs = profile.xs, span = xs.at(-1) - xs[0];
  let peak = xs[0], dmin = Infinity;
  for (const x of xs) { const dd = Math.abs(wrap180(azOf(x) + best.turnDeg - sunAz)); if (dd < dmin) { dmin = dd; peak = x; } }
  if (dmin > 3 || peak < xs[0] + 0.1 * span || peak > xs.at(-1) - 0.1 * span) return null;
  const mid = (xs[0] + xs.at(-1)) / 2, toward = (azOf(mid) + best.turnDeg + 360) % 360;
  return { contrast, r2: best.r2, turnDeg: wrap180(best.turnDeg), headings: [toward, (toward + 180) % 360], profile };
}

/** Does a view whose middle points at `heading` agree with a glow cue (toward the sun, or away, within agreeDeg)? */
export function glowAgrees(cue, heading, agreeDeg = GLOW.agreeDeg) {
  return cue.headings.some(h => Math.abs(wrap180(heading - h)) <= agreeDeg);
}
