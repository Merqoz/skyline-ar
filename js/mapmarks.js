// ---------------------------------------------------------------------------
// Marks shared by the view, the toposcope and the big map: the line
// an aircraft or ship leaves behind it, and the plan-view glyph of each.
// ---------------------------------------------------------------------------

import { DEG } from './geo.js';

const INK = '8,10,13';

/** The colour a target is drawn in: snow for aircraft, glacier for ships. */
export function trafficRGB(t) {
  if (t.emergency) return '255,124,110';
  return t.kind === 'vessel' ? '143,198,230' : '244,241,234';
}

/**
 * A fading line through screen points, oldest first: faint at the tail,
 * firm at the head. A null point breaks the line (it was behind the camera),
 * and so does a step longer than `maxJump` (a wrap behind the viewer).
 * Stretches marked `hidden` are dashed and fainter, like a hidden icon.
 *
 * Drawn in runs of up to eight points, each one stroke with a gradient from
 * the alpha at its first point to the alpha at its last: a smooth fade for
 * a few strokes per trail (short enough that a circling helicopter still
 * fades along its circle). Runs end square, so where two meet their
 * translucent ends do not overlap into a bright dot. All the dark halos go
 * down before any of the lines. `floor` is how much of `top` the tail
 * keeps: a whole path fades less than a trail, so all of it can be read.
 */
export function strokeTrail(ctx, pts, { rgb, top = 0.7, width = 1.5, maxJump = Infinity, halo = true, floor = 0.1 } = {}) {
  const n = pts.length;
  if (n < 2) return 0;
  const RUN = 8;
  const alphaAt = (i) => { const f = i / (n - 1); return top * (floor + (1 - floor) * f * f); };
  const ok = (p, q) => p && q && Math.hypot(q.x - p.x, q.y - p.y) <= maxJump;
  const runs = [];
  let i = 1;
  while (i < n) {
    if (!ok(pts[i - 1], pts[i])) { i++; continue; }
    const hidden = !!(pts[i - 1].hidden || pts[i].hidden);
    const run = [pts[i - 1], pts[i]];
    let j = i + 1;
    while (j < n && j < i + RUN && ok(pts[j - 1], pts[j]) && !!(pts[j - 1].hidden || pts[j].hidden) === hidden) {
      run.push(pts[j]);
      j++;
    }
    runs.push({ run, hidden, a0: alphaAt(i - 1), a1: alphaAt(j - 1) });
    i = j;
  }
  if (!runs.length) return 0;

  const path = (run) => {
    ctx.beginPath();
    ctx.moveTo(run[0].x, run[0].y);
    for (let k = 1; k < run.length; k++) ctx.lineTo(run[k].x, run[k].y);
  };
  const fade = (r, colour, k) => {
    const a = r.run[0], b = r.run[r.run.length - 1];
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.5) return `rgba(${colour},${(r.a1 * k).toFixed(3)})`;
    const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
    g.addColorStop(0, `rgba(${colour},${(r.a0 * k).toFixed(3)})`);
    g.addColorStop(1, `rgba(${colour},${(r.a1 * k).toFixed(3)})`);
    return g;
  };
  ctx.save();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  if (halo) {
    ctx.lineWidth = width + 2;
    for (const r of runs) {
      if (r.hidden) continue;
      path(r.run);
      ctx.strokeStyle = fade(r, INK, 0.45);
      ctx.stroke();
    }
  }
  ctx.lineWidth = width;
  for (const r of runs) {
    path(r.run);
    if (r.hidden) {
      ctx.setLineDash([3, 4]);
      ctx.strokeStyle = fade(r, rgb, 0.55);
      ctx.stroke();
      ctx.setLineDash([]);
    } else {
      ctx.strokeStyle = fade(r, rgb, 1);
      ctx.stroke();
    }
  }
  ctx.restore();
  return runs.length;
}

// A plane seen from above, nose along +x, about 11 units long.
const PLAN_PLANE = [[5, 0, 1], [1, -1, 0], [-1.5, -5, 0], [-3, -5, 0], [-2, -1, 0], [-4, -1, 0],
  [-5.2, -2.6, 0], [-6, -2.6, 0], [-5.4, 0, 0], [-6, 2.6, 0], [-5.2, 2.6, 0], [-4, 1, 0], [-2, 1, 0],
  [-3, 5, 0], [-1.5, 5, 0], [1, 1, 0]];

/**
 * The plan-view glyph of one target, north up, pointing along its track:
 * a plane for aircraft, a pointed hull for a ship under way, a dot for one
 * lying still. `scale` 1 suits the toposcope; the big map uses more.
 */
export function drawTrafficGlyph(ctx, t, x, y, scale = 1) {
  const moving = t.speed > 0.5 && t.track !== null && t.track !== undefined;
  const rgb = trafficRGB(t);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  if (t.kind === 'aircraft') {
    ctx.rotate(((moving ? t.track : 0) - 90) * DEG);
    for (const [px, py, m] of PLAN_PLANE) {
      if (m) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fillStyle = `rgba(${rgb},${t.hidden ? 0.55 : 1})`;
  } else if (moving) {
    ctx.rotate((t.track - 90) * DEG);
    ctx.moveTo(4.6, 0); ctx.lineTo(1.4, -2.3); ctx.lineTo(-4, -2.3); ctx.lineTo(-4, 2.3); ctx.lineTo(1.4, 2.3);
    ctx.closePath();
    ctx.fillStyle = `rgba(${rgb},${t.hidden ? 0.6 : 1})`;
  } else {
    ctx.arc(0, 0, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(${rgb},${t.hidden ? 0.6 : 1})`;
  }
  ctx.strokeStyle = `rgba(${INK},0.85)`;
  ctx.lineWidth = 1.1 / scale;                      // the same outline at any size
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}
