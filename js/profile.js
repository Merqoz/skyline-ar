// ---------------------------------------------------------------------------
// The line of sight, as a cross-section.
//
// Every card that names a place answers the question this whole app is built
// on: can you see it from here, and if not, what is in the way? The profile
// samples the ground along the straight line from your eye to the target and
// replays the horizon engine's rule along it: a piece of ground is in view
// only if nothing nearer rises above it. Ground you can see is drawn lit and
// coloured like the contours in the live view (alpenglow near, glacier far);
// the dead ground behind crests is drawn dark; and the sight line shows
// where, if anywhere, the view is cut.
//
// Heights are true elevations, so the grid reads in metres. The Earth's
// curve (less refraction) bends the sight line instead — over 20 km it bows
// ~27 m above the straight chord you would draw on paper.
// ---------------------------------------------------------------------------

import { EFFECTIVE_EARTH_RADIUS, zoomForDistance } from './config.js';
import { DEG, clamp, destPoint } from './geo.js';
import { apparentAngle } from './horizon.js';
import { distColor } from './palette.js';

export const PROFILE_SAMPLES = 161;
const LOS_TOL = 0.06;        // degrees — the allowance isPeakVisible uses
const GRAZE_DEG = 0.2;       // closer than this and the view "just clears"
const DIP_DEG = 0.25;        // a rise only counts if the line dips away behind it
const WATER_M = 0.5;         // at or below: sea (depths are lifted to 0 on load)
const R2 = 2 * EFFECTIVE_EARTH_RADIUS;

/**
 * Sample the ground from the observer out to, and a little past, a target.
 *
 * target: { dist, az, elev, visible? }
 *   elev     — the height the sight line aims at (a summit's top, not its slope)
 *   visible  — what the rest of the app decided, if it has; the profile then
 *              agrees with it rather than contradicting the view by a hair
 */
export async function sampleProfile(store, horizon, target,
  { samples = PROFILE_SAMPLES, beyond, signal } = {}) {
  const { lat, lon, obsElev, obsGround } = horizon;
  const D = Math.max(1, target.dist);
  const end = D + (beyond ?? clamp(D * 0.08, 120, 2500));
  const n = samples;
  const d = new Float32Array(n), h = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const di = end * i / (n - 1);
    d[i] = di;
    if (i === 0) { h[0] = obsGround; continue; }
    const p = destPoint(lat, lon, di, target.az);
    const z = zoomForDistance(di);
    let v = store.trySample(p.lat, p.lon, z);
    if (v === undefined) {
      if (signal?.aborted) throw new DOMException('cancelled', 'AbortError');
      await store.ensure(p.lat, p.lon, z);
      v = store.trySample(p.lat, p.lon, z) ?? 0;
    }
    h[i] = v > 0 ? v : 0;
  }
  const prof = analyseProfile({
    d, h, n, end, obsElev, obsGround,
    target: { ...target, dist: D },
  });
  // The samples are ~1/160 of the way apart, which can step over the very
  // top of a sharp ridge. Look again around the tightest point before
  // deciding, so "hidden behind a 1 210 m rise" names the rise's real height
  // and a ridge that nearly cuts the line is not missed between samples.
  if (prof.tight || prof.rise) {
    if (prof.tight) prof.tight = await refineCut(store, horizon, prof, target.az, prof.tight);
    if (prof.rise) prof.rise = await refineCut(store, horizon, prof, target.az, prof.rise);
    classify(prof);
  }
  return prof;
}

async function refineCut(store, horizon, prof, az, cut) {
  const { lat, lon, obsElev } = horizon;
  const a = prof.d[Math.max(0, cut.i - 1)], b = prof.d[Math.min(prof.n - 1, cut.i + 1)];
  let best = cut;
  let bestEx = apparentAngle(cut.h, obsElev, cut.d) - prof.aim;
  for (let k = 0; k <= 16; k++) {
    const x = a + (b - a) * (k / 16);
    if (x < 60) continue;
    const p = destPoint(lat, lon, x, az);
    const z = zoomForDistance(x);
    let v = store.trySample(p.lat, p.lon, z);
    if (v === undefined) {
      await store.ensure(p.lat, p.lon, z);
      v = store.trySample(p.lat, p.lon, z) ?? 0;
    }
    v = v > 0 ? v : 0;
    const ex = apparentAngle(v, obsElev, x) - prof.aim;
    if (ex > bestEx) {
      bestEx = ex;
      best = { i: cut.i, d: x, h: v, clearance: sightHeight(obsElev, prof.aim, x) - v };
    }
  }
  return best;
}

/** Height of the sight line above sea level at distance x (it bows with the Earth). */
export function sightHeight(obsElev, aimDeg, x) {
  return obsElev + x * Math.tan(aimDeg * DEG) + (x * x) / R2;
}

/**
 * Visibility of every sample, and what (if anything) cuts the sight line.
 * Pure: takes sampled arrays, so it can be tested without any terrain.
 */
export function analyseProfile(prof) {
  const { d, h, n, obsElev, target } = prof;
  const D = target.dist;
  const aim = apparentAngle(target.elev, obsElev, D);

  // In view: nothing nearer along the ray rises higher (horizon.js's rule).
  const visible = new Uint8Array(n);
  let runMax = -91;
  for (let i = 0; i < n; i++) {
    if (d[i] < 40) { visible[i] = 1; continue; }
    const a = apparentAngle(h[i], obsElev, d[i]);
    if (a >= runMax) { visible[i] = 1; runMax = a; }
  }

  // The sight line itself, tested over the same span isPeakVisible uses: the
  // last few hundred metres belong to the target's own slopes. The tightest
  // point is where the ground comes closest to (or over) the line.
  const stop = Math.max(200, D - 400);
  let worst = -Infinity, wi = -1;
  for (let i = 0; i < n; i++) {
    if (d[i] < 60 || d[i] >= stop) continue;
    const ex = apparentAngle(h[i], obsElev, d[i]) - aim;
    if (ex > worst) { worst = ex; wi = i; }
  }
  const cutAt = (i) => (i >= 0
    ? { i, d: d[i], h: h[i], clearance: sightHeight(obsElev, aim, d[i]) - h[i] }
    : null);

  // A "rise" in the way must be a landform of its own: walking on from it
  // toward the target, the ground has to fall away below the line before
  // the target's own slopes climb to meet it. Otherwise every summit would
  // "just clear" its own shoulder.
  let rise = -Infinity, ri = -1, minAfter = Infinity;
  for (let i = n - 1; i >= 0; i--) {
    if (d[i] >= D) continue;
    if (d[i] < 60) break;
    const ex = apparentAngle(h[i], obsElev, d[i]) - aim;
    if (d[i] < stop && ex - minAfter >= DIP_DEG && ex > rise) { rise = ex; ri = i; }
    minAfter = Math.min(minAfter, ex);
  }

  return classify({ ...prof, visible, aim, tight: cutAt(wi), rise: cutAt(ri), water: (i) => h[i] <= WATER_M });
}

/** Blocked, grazed or clear — from the tightest point on the line. */
function classify(prof) {
  const t = prof.tight;
  const excess = (c) => (c ? apparentAngle(c.h, prof.obsElev, c.d) - prof.aim : -Infinity);
  const ex = excess(t);
  let blocked = !!t && ex > LOS_TOL;
  // Where the rest of the app has already ruled, agree with it: the two
  // tests sample the ground at slightly different points, and a card that
  // contradicts the label it was opened from is worse than either answer.
  if (prof.target.visible === true) blocked = false;
  else if (prof.target.visible === false && t) blocked = true;
  prof.blocked = blocked;
  prof.blocker = blocked ? t : null;
  // "Just clears": the nearest separate rise, when it comes close.
  const r = prof.rise;
  prof.graze = !blocked && r && excess(r) > -GRAZE_DEG && prof.target.dist > 600 ? r : null;
  return prof;
}

/** 1-2-5 steps: the tick spacing a person would choose. */
export function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}

/**
 * Scales, ticks and the honest vertical exaggeration for a plot box.
 * Height is stretched to make the shape readable, never squashed below
 * true scale, and the stretch is reported so the chart can say so.
 */
export function layoutProfile(prof, w, h, { padL = 0, padR = 0, padT = 0, padB = 0 } = {}) {
  const x0 = padL, x1 = w - padR, y0 = padT, y1 = h - padB;
  const pw = Math.max(10, x1 - x0), ph = Math.max(10, y1 - y0);

  let lo = prof.obsGround, hi = Math.max(prof.obsElev, prof.target.elev);
  for (let i = 0; i < prof.n; i++) { lo = Math.min(lo, prof.h[i]); hi = Math.max(hi, prof.h[i]); }
  const span = Math.max(hi - lo, 40);
  const bottom = lo - span * 0.07;
  let top = hi + span * 0.24;                    // headroom for the labels

  let ex = (prof.end * ph) / (pw * (top - bottom));
  if (ex < 1) { top = bottom + (prof.end * ph) / pw; ex = 1; }

  const X = (x) => x0 + (x / prof.end) * pw;
  const Y = (e) => y1 - ((e - bottom) / (top - bottom)) * ph;

  const xs = niceStep(prof.end / 4);
  const xTicks = [];
  for (let t = 0; t <= prof.end + 1e-6; t += xs) xTicks.push(t);

  const ys = niceStep((top - bottom) / 3.2);
  const yTicks = [];
  for (let t = Math.ceil(bottom / ys) * ys; t < top; t += ys) {
    if (Y(t) > y0 + 6 && Y(t) < y1 - 8) yTicks.push(t);
  }
  return { x0, x1, y0, y1, pw, ph, X, Y, top, bottom, ex, xTicks, xStep: xs, yTicks };
}

/** Nearest sample to a screen x, for the scrubbing readout. */
export function sampleAt(prof, L, x) {
  const t = clamp((x - L.x0) / L.pw, 0, 1);
  return Math.round(t * (prof.n - 1));
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

const C = {
  well: '#161a1e',              // the chart's own surface (see .dt-profile)
  grid: 'rgba(244,241,234,0.075)',
  axis: 'rgba(244,241,234,0.2)',
  tick: '#808b83',              // stone-dim
  text: '#f4f1ea',              // snow
  text2: '#a7b0a6',             // stone
  dead: '#0c0f12',
  deadEdge: 'rgba(167,176,166,0.38)',
  water: '#8fc6e6',
  warn: '#ff7c6e',
  you: '#f4f1ea',
  mark: { peak: '#ff8fa3', poi: '#cddc6a', ridge: '#8fc6e6', place: '#fce2be', water: '#8fc6e6' },
};
const F_UI = 'Archivo, system-ui, sans-serif';
const F_MONO = '"Martian Mono", ui-monospace, monospace';

function font(ctx, weight, size, family, stretch = 'normal') {
  ctx.font = `${weight} ${size}px ${family}`;
  if ('fontStretch' in ctx) ctx.fontStretch = stretch;
}

/** Text with a halo in the well colour, so it reads over lines and ground. */
function label(ctx, text, x, y, fill, align = 'left') {
  ctx.textAlign = align;
  ctx.lineJoin = 'round';
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = C.well;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

const fmtM = (m) => `${Math.round(m).toLocaleString('en-US').replace(/,/g, ' ')}`;

/** Distance ticks in km once the axis passes a kilometre (0.5, 1, 1.5 …). */
function fmtTick(t, step, end) {
  if (end < 1000) return `${Math.round(t)}`;
  return `${+(t / 1000).toFixed(step % 1000 ? 1 : 0)}`;
}

/** The run boundaries of a per-sample flag: [[i0, i1], ...] inclusive. */
function runs(n, flag) {
  const out = [];
  let s = -1;
  for (let i = 0; i < n; i++) {
    if (flag(i)) { if (s < 0) s = i; }
    else if (s >= 0) { out.push([s, i - 1]); s = -1; }
  }
  if (s >= 0) out.push([s, n - 1]);
  return out;
}

/**
 * Draw the cross-section. `opts`:
 *   kind      'peak' | 'poi' | 'ridge' | 'place' | 'water' — the target's mark
 *   maxDist   the view distance, for the near→far contour colour
 *   scrub     sample index under the finger, or -1
 *   targetLabel  short text by the target (its height)
 */
export function drawProfile(ctx, prof, L, opts = {}) {
  const { kind = 'peak', maxDist = prof.end, scrub = -1, targetLabel } = opts;
  const { d, h, n, visible } = prof;
  const { X, Y, x0, x1, y0, y1 } = L;
  const D = prof.target.dist;

  // Grid: hairlines at round heights, labelled inside the plot.
  ctx.lineWidth = 1;
  font(ctx, 500, 9.5, F_MONO, 'condensed');
  ctx.textBaseline = 'alphabetic';
  L.yTicks.forEach((t, k) => {
    const y = Math.round(Y(t)) + 0.5;
    ctx.strokeStyle = C.grid;
    ctx.lineWidth = 1;                      // the label halo below changes it
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    const last = k === L.yTicks.length - 1;
    label(ctx, `${fmtM(t)}${last ? ' m' : ''}`, x0 + 2, y - 3, C.tick);
  });

  // The ground: one silhouette, dark everywhere it is hidden.
  const ground = new Path2D();
  ground.moveTo(X(d[0]), y1);
  for (let i = 0; i < n; i++) ground.lineTo(X(d[i]), Y(h[i]));
  ground.lineTo(X(d[n - 1]), y1);
  ground.closePath();
  ctx.fillStyle = C.dead;
  ctx.fill(ground);

  const lit = runs(n, (i) => visible[i] && !prof.water(i));
  const wet = runs(n, (i) => prof.water(i));
  const half = (X(d[1]) - X(d[0])) / 2;       // half a sample, in pixels

  // Lit ground glows faintly beneath its surface — the light that reaches it.
  ctx.save();
  ctx.clip(ground);
  for (const [a, b] of lit) {
    if (b <= a) continue;
    for (const [lw, al] of [[22, 0.05], [9, 0.07]]) {
      ctx.strokeStyle = `rgba(244,241,234,${al})`;
      ctx.lineWidth = lw;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = a; i <= b; i++) {
        if (i === a) ctx.moveTo(X(d[i]), Y(h[i])); else ctx.lineTo(X(d[i]), Y(h[i]));
      }
      ctx.stroke();
    }
  }
  // Open water: a flat sheet, tinted.
  for (const [a, b] of wet) {
    ctx.fillStyle = 'rgba(143,198,230,0.10)';
    const xa = Math.max(x0, X(d[a]) - half), xb = Math.min(x1, X(d[b]) + half);
    ctx.fillRect(xa, Y(0), xb - xa, y1 - Y(0));
  }
  ctx.restore();

  // Surface edge: dim where dead, contour-coloured where seen.
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 1.2;
  ctx.strokeStyle = C.deadEdge;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    if (i === 0) ctx.moveTo(X(d[i]), Y(h[i])); else ctx.lineTo(X(d[i]), Y(h[i]));
  }
  ctx.stroke();

  for (const [a, b] of lit) {
    if (b <= a) continue;
    const g = ctx.createLinearGradient(X(d[a]), 0, X(d[b]), 0);
    g.addColorStop(0, distColor(d[a], maxDist, 1));
    g.addColorStop(1, distColor(d[b], maxDist, 1));
    ctx.strokeStyle = g;
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = a; i <= b; i++) {
      if (i === a) ctx.moveTo(X(d[i]), Y(h[i])); else ctx.lineTo(X(d[i]), Y(h[i]));
    }
    ctx.stroke();
  }
  for (const [a, b] of wet) {
    ctx.strokeStyle = C.water;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(Math.max(x0, X(d[a]) - half), Y(0));
    ctx.lineTo(Math.min(x1, X(d[b]) + half), Y(0));
    ctx.stroke();
  }

  // The sight line, bowed by the Earth; broken off where the ground cuts it.
  const eye = { x: X(0), y: Y(prof.obsElev) };
  const tgt = { x: X(D), y: Y(prof.target.elev) };
  const cut = prof.blocker ? prof.blocker.d : D;
  const along = (from, to, steps = 36) => {
    for (let k = 0; k <= steps; k++) {
      const x = from + (to - from) * (k / steps);
      const px = X(x), py = Y(sightHeight(prof.obsElev, prof.aim, x));
      if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
  };
  ctx.lineWidth = 1.3;
  ctx.strokeStyle = 'rgba(244,241,234,0.85)';
  ctx.beginPath(); along(0, cut); ctx.stroke();
  if (prof.blocker) {
    ctx.strokeStyle = C.warn;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); along(cut, D, 18); ctx.stroke();
    ctx.setLineDash([]);
  }

  // Standing on a pole: a fly-up height shown as a stem above the ground.
  if (prof.obsElev - prof.obsGround > 6) {
    ctx.strokeStyle = 'rgba(244,241,234,0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(eye.x, Y(prof.obsGround)); ctx.lineTo(eye.x, eye.y); ctx.stroke();
    ctx.setLineDash([]);
  }

  // Marks carry a 2px ring in the well colour, so they read over any line.
  const ring = (draw, fill) => {
    ctx.lineWidth = 2;
    ctx.strokeStyle = C.well;
    ctx.fillStyle = fill;
    ctx.beginPath(); draw(); ctx.closePath(); ctx.stroke(); ctx.fill();
  };
  ring(() => ctx.arc(eye.x, eye.y, 4.2, 0, Math.PI * 2), C.you);

  const markCol = C.mark[kind] ?? C.mark.peak;
  if (kind === 'peak') {
    ring(() => { ctx.moveTo(tgt.x, tgt.y - 7); ctx.lineTo(tgt.x + 6, tgt.y + 3.5); ctx.lineTo(tgt.x - 6, tgt.y + 3.5); }, markCol);
  } else if (kind === 'poi') {
    ring(() => { ctx.moveTo(tgt.x, tgt.y - 6); ctx.lineTo(tgt.x + 6, tgt.y); ctx.lineTo(tgt.x, tgt.y + 6); ctx.lineTo(tgt.x - 6, tgt.y); }, markCol);
  } else {
    ring(() => ctx.arc(tgt.x, tgt.y, 4.5, 0, Math.PI * 2), markCol);
  }

  if (prof.blocker) {
    const b = { x: X(prof.blocker.d), y: Y(prof.blocker.h) };
    ring(() => ctx.arc(b.x, b.y, 3.6, 0, Math.PI * 2), C.warn);
  } else if (prof.graze) {
    const g = { x: X(prof.graze.d), y: Y(prof.graze.h) };
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = C.text;
    ctx.beginPath(); ctx.arc(g.x, g.y, 4, 0, Math.PI * 2); ctx.stroke();
  }

  // Direct labels: you, and the target. Values in text colours, never in
  // the mark's colour (the mark beside them carries identity).
  font(ctx, 650, 11, F_UI);
  const youTop = Math.max(y0 + 11, eye.y - 9);
  label(ctx, 'You', eye.x + 1, youTop, C.text);
  if (targetLabel && scrub < 0) {          // the readout takes its place while scrubbing
    font(ctx, 600, 10.5, F_MONO, 'condensed');
    const right = tgt.x > x1 - 48;
    label(ctx, targetLabel, right ? tgt.x + 7 : tgt.x, Math.max(y0 + 10, tgt.y - 11), C.text, right ? 'right' : 'center');
  }

  // Distance axis.
  ctx.strokeStyle = C.axis;
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x0, y1 + 0.5); ctx.lineTo(x1, y1 + 0.5); ctx.stroke();
  font(ctx, 500, 9.5, F_MONO, 'condensed');
  ctx.fillStyle = C.tick;
  ctx.textBaseline = 'top';
  const unit = prof.end >= 1000 ? 'km' : 'm';
  L.xTicks.forEach((t, k) => {
    const x = X(t);
    ctx.strokeStyle = C.axis;
    ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, y1); ctx.lineTo(Math.round(x) + 0.5, y1 + 3); ctx.stroke();
    const last = k === L.xTicks.length - 1;
    const txt = `${fmtTick(t, L.xStep, prof.end)}${last ? ` ${unit}` : ''}`;
    ctx.textAlign = k === 0 ? 'left' : (x > x1 - 30 ? 'right' : 'center');
    ctx.fillText(txt, k === 0 ? x : Math.min(x, x1), y1 + 5);
  });
  ctx.textBaseline = 'alphabetic';

  if (scrub >= 0 && scrub < n) drawScrub(ctx, prof, L, scrub);
}

/** The crosshair and its readout while a finger runs along the profile. */
function drawScrub(ctx, prof, L, i) {
  const { X, Y, y0, y1, x0, x1 } = L;
  const x = X(prof.d[i]), y = Y(prof.h[i]);
  ctx.strokeStyle = 'rgba(244,241,234,0.55)';
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, y0); ctx.lineTo(Math.round(x) + 0.5, y1); ctx.stroke();

  const water = prof.water(i);
  const seen = prof.visible[i];
  ctx.lineWidth = 2;
  ctx.strokeStyle = C.well;
  ctx.fillStyle = water ? C.water : seen ? C.text : C.tick;
  ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.stroke(); ctx.fill();

  const dist = prof.d[i];
  const where = dist < 1000 ? `${Math.round(dist)} m` : `${(dist / 1000).toFixed(1)} km`;
  const main = water ? 'Water' : `${fmtM(prof.h[i])} m`;
  const sub = `${where} out, ${seen ? 'in view' : 'out of sight'}`;
  font(ctx, 700, 12, F_UI);
  const w1 = ctx.measureText(main).width;
  font(ctx, 500, 10.5, F_UI);
  const w2 = ctx.measureText(sub).width;
  const bw = Math.max(w1, w2) + 16, bh = 36;
  let bx = x + 10;
  if (bx + bw > x1) bx = x - 10 - bw;
  bx = clamp(bx, x0, x1 - bw);
  const by = y0 + 2;
  ctx.fillStyle = 'rgba(10,12,14,0.92)';
  ctx.strokeStyle = 'rgba(244,241,234,0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(bx, by, bw, bh, 7); else ctx.rect(bx, by, bw, bh);
  ctx.fill(); ctx.stroke();
  ctx.textAlign = 'left';
  font(ctx, 700, 12, F_UI);
  ctx.fillStyle = C.text;
  ctx.fillText(main, bx + 8, by + 15);
  font(ctx, 500, 10.5, F_UI);
  ctx.fillStyle = C.text2;
  ctx.fillText(sub, bx + 8, by + 29);
}
