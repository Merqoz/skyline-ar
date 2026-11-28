// ---------------------------------------------------------------------------
// Renderer.
//
// One 2D canvas draws everything through a single pinhole camera model, so
// every mark on screen is anchored to a real world direction: the terrain
// contour, the peak labels, the compass ribbon and the pitch ladder all
// share the same projection and therefore stay glued to the landscape when
// you pitch, yaw or roll the phone.
//
// Contour design: the skyline is colour-graded by distance — sunrise amber
// for nearby ridges fading to glacial blue far away — drawn as a smoothed
// curve with a soft depth wash beneath it, so the line reads as the edge of
// a landform rather than a squiggle floating over the camera image.
// ---------------------------------------------------------------------------

import { DEG, RAD, cardinal, clamp, dirFromAzEl, fmtDist, fmtElev,
         headingFromBasis, lerp, pitchFromBasis, wrap360 } from './geo.js';
import { EFFECTIVE_EARTH_RADIUS } from './config.js';
import { sampleHorizon } from './horizon.js';

const idx = (n, k) => ((k % n) + n) % n;

const NEAR_RGB = [245, 163, 83];   // --accent, close ridges
const FAR_RGB  = [127, 180, 217];  // --far, distant ridges

const SKY_TOP = '#5b98d6', SKY_MID = '#b9d3ec', SKY_HORIZON = '#f1efe4';
const TERRAIN_NEAR = [96, 116, 96];    // mossy near slopes
const TERRAIN_FAR = [116, 142, 170];   // blue-grey distance
const HAZE = [196, 214, 232];

const SNOW = 'rgba(238,243,248,';
const INK = 'rgba(9,14,23,';

function mixRGB(a, b, t) {
  return [Math.round(lerp(a[0], b[0], t)), Math.round(lerp(a[1], b[1], t)), Math.round(lerp(a[2], b[2], t))];
}

/** Colour for terrain at `dist`; far ridges also lose presence (aerial depth). */
function distColor(dist, maxDist, alpha = 1) {
  const t = clamp(dist / maxDist, 0, 1) ** 0.7;
  const [r, g, b] = mixRGB(NEAR_RGB, FAR_RGB, t);
  return `rgba(${r},${g},${b},${alpha * lerp(1, 0.8, t)})`;
}

// ---------------------------------------------------------------------------
// Projection helpers (shared with align.js)
// ---------------------------------------------------------------------------

/** World direction → screen point, or null if behind the camera / far outside. */
export function projectDir(d, basis, focal, w, h) {
  const cz = d.x * basis.f.x + d.y * basis.f.y + d.z * basis.f.z;
  if (cz <= 0.05) return null;
  const cx = d.x * basis.r.x + d.y * basis.r.y + d.z * basis.r.z;
  const cy = d.x * basis.u.x + d.y * basis.u.y + d.z * basis.u.z;
  const x = w / 2 + (cx / cz) * focal;
  const y = h / 2 - (cy / cz) * focal;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (Math.abs(x - w / 2) > w * 3 || Math.abs(y - h / 2) > h * 3) return null;
  return { x, y, z: cz };
}

/** Azimuth span to draw: the view diagonal, so a rolled phone still fills. */
function viewSpan(horizon, focal, w, h) {
  const halfDiag = Math.atan(Math.hypot(w, h) / 2 / focal) * RAD;
  const half = Math.min(179, halfDiag + 6);
  const step = clamp((2 * half) / 700, 0.05, horizon.azStep);
  return { half, step };
}

/**
 * Project the skyline into screen space. Points are sampled finely enough
 * that the curve stays smooth when pinched in, and interpolated with a
 * clamped spline so no fake summits appear between DEM samples.
 * Used by the render loop and by auto-align (align.js).
 */
export function projectSkylinePoints(horizon, basis, focal, w, h) {
  const heading = headingFromBasis(basis.f, basis.u);
  const { half, step } = viewSpan(horizon, focal, w, h);
  const pts = [];
  for (let a = -half; a <= half; a += step) {
    const az = heading + a;
    const s = sampleHorizon(horizon, az);
    const p = projectDir(dirFromAzEl(az, s.angle), basis, focal, w, h);
    pts.push(p ? { x: p.x, y: p.y, dist: s.dist } : null);
  }
  return pts;
}

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

/** Split a point list into unbroken runs, dropping fragments shorter than n. */
function runsOf(pts, minLen) {
  const runs = [];
  let cur = [];
  for (const p of pts) {
    if (p) cur.push(p);
    else { if (cur.length >= minLen) runs.push(cur); cur = []; }
  }
  if (cur.length >= minLen) runs.push(cur);
  return runs;
}

/** Trace a run as a quadratic-smoothed curve (kills polyline faceting). */
function tracePath(ctx, run) {
  ctx.beginPath();
  ctx.moveTo(run[0].x, run[0].y);
  for (let i = 1; i < run.length - 1; i++) {
    const a = run[i], b = run[i + 1];
    ctx.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
  }
  const last = run[run.length - 1];
  ctx.lineTo(last.x, last.y);
}

/** Stroke style that grades along the run by each point's distance. */
function runGradient(ctx, run, maxDist, alpha) {
  const a = run[0], b = run[run.length - 1];
  if (Math.hypot(b.x - a.x, b.y - a.y) < 2) return distColor(a.dist ?? 0, maxDist, alpha);
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  const N = Math.min(14, run.length);
  for (let i = 0; i < N; i++) {
    const p = run[Math.round(i * (run.length - 1) / (N - 1))];
    g.addColorStop(i / (N - 1), distColor(p.dist ?? 0, maxDist, alpha));
  }
  return g;
}

const meanDist = (run) => run.reduce((s, p) => s + (p.dist ?? 0), 0) / run.length;

// ---------------------------------------------------------------------------

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.horizon = null;
    this.peaks = [];
    this.selectedId = null;
  }

  setHorizon(h) { this.horizon = h; }
  setPeaks(p) { this.peaks = p; }

  _resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { w, h };
  }

  /** Draw one frame. Returns aim info + on-screen peak positions for hit-testing. */
  render({ basis, focal, mode, settings }) {
    const { w, h } = this._resize();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const heading = headingFromBasis(basis.f, basis.u);
    const pitch = pitchFromBasis(basis.f);
    const hfov = 2 * Math.atan((w / 2) / focal) * RAD;
    const P = (d) => projectDir(d, basis, focal, w, h);

    if (mode === 'virtual') this._drawSky(ctx, w, h, P, heading);

    let center = null;
    if (this.horizon) {
      if (mode === 'virtual') this._fillTerrain(ctx, w, h, basis, focal);
      if (settings.showRidges) this._drawRidges(ctx, basis, focal, w, h);
      this._drawSkyline(ctx, projectSkylinePoints(this.horizon, basis, focal, w, h), mode, h);
      center = { type: 'ridge', az: heading, ...sampleHorizon(this.horizon, heading) };
    }

    const peakHits = settings.showLabels ? this._drawPeaks(ctx, P, w, h) : [];

    if (settings.showInstruments !== false) {
      this._drawCompass(ctx, w, h, P, heading, pitch, hfov);
      this._drawLadder(ctx, w, h, P, heading, pitch, hfov);
      if (this.horizon) this._drawLegend(ctx, w, h);
    }
    this._drawCrosshair(ctx, w, h);

    return { center, peakHits, heading, pitch, hfov };
  }

  // ----- terrain contour -------------------------------------------------------

  _drawSkyline(ctx, pts, mode, h) {
    const H = this.horizon;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const run of runsOf(pts, 2)) {
      if (mode === 'ar') this._wash(ctx, run, H.maxDist, h);

      // Contact shadow just below the line: separates it from bright sky.
      ctx.save();
      ctx.translate(0, 1.5);
      ctx.strokeStyle = INK + '0.45)';
      ctx.lineWidth = 3.4;
      tracePath(ctx, run);
      ctx.stroke();
      ctx.restore();

      // Soft glow, then the crisp graded line.
      ctx.strokeStyle = runGradient(ctx, run, H.maxDist, 0.2);
      ctx.lineWidth = 7;
      tracePath(ctx, run);
      ctx.stroke();

      ctx.strokeStyle = runGradient(ctx, run, H.maxDist, 1);
      ctx.lineWidth = mode === 'ar' ? 2.4 : 2;
      tracePath(ctx, run);
      ctx.stroke();
    }
  }

  /** Fading tint under the ridge so the contour reads as a landform edge. */
  _wash(ctx, run, maxDist, h) {
    let top = Infinity, bot = -Infinity;
    for (const p of run) { if (p.y < top) top = p.y; if (p.y > bot) bot = p.y; }
    top = clamp(top, -40, h); bot = clamp(bot, -40, h);
    const depth = 130;
    const g = ctx.createLinearGradient(0, top, 0, bot + depth);
    const base = distColor(meanDist(run), maxDist, 1).replace(/rgba\(([^)]+),[^,]+\)/, 'rgba($1,');
    g.addColorStop(0, base + '0.15)');
    g.addColorStop(0.55, base + '0.05)');
    g.addColorStop(1, base + '0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    tracePath(ctx, run);
    ctx.lineTo(run[run.length - 1].x, bot + depth);
    ctx.lineTo(run[0].x, bot + depth);
    ctx.closePath();
    ctx.fill();
  }

  /**
   * Contours of the landforms standing in front of the skyline.
   *
   * These come from horizon.ridges: points where visibility flips from
   * visible to hidden, linked across azimuths. Each polyline is the top edge
   * of one mountain or ridge you can actually see — terrain hidden behind it
   * was never recorded, so it cannot be drawn.
   */
  _drawRidges(ctx, basis, focal, w, h) {
    const H = this.horizon;
    if (!H.ridges?.length) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const ridge of H.ridges) {
      const pts = [];
      for (const q of ridge.pts) {
        const p = projectDir(dirFromAzEl(q.az, q.angle), basis, focal, w, h);
        pts.push(p ? { x: p.x, y: p.y, dist: q.dist } : null);
      }
      for (const run of runsOf(pts, 4)) {
        ctx.strokeStyle = INK + '0.32)';
        ctx.lineWidth = 2.8;
        ctx.save(); ctx.translate(0, 1); tracePath(ctx, run); ctx.stroke(); ctx.restore();
        ctx.strokeStyle = runGradient(ctx, run, H.maxDist, 0.62);
        ctx.lineWidth = 1.5;
        tracePath(ctx, run);
        ctx.stroke();
      }
    }
  }

  // ----- virtual panorama --------------------------------------------------------

  _drawSky(ctx, w, h, P, heading) {
    const p0 = P(dirFromAzEl(heading, 0));
    const yh = p0 ? clamp(p0.y, 1, h * 1.6) : h * 0.55;
    const g = ctx.createLinearGradient(0, Math.min(0, yh - h), 0, yh);
    g.addColorStop(0, SKY_TOP);
    g.addColorStop(0.68, SKY_MID);
    g.addColorStop(1, SKY_HORIZON);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  /**
   * Shaded 3D terrain, built from the visible profiles.
   *
   * Each ray carries the upper envelope of the terrain it can see, so the
   * surface is drawn as a stack of quads per azimuth step: one per profile
   * segment, spanning to the next ray at the same elevation angles. Because
   * only visible samples exist in a profile, occlusion is already resolved —
   * there is no depth buffer and no hidden-surface pass, and nothing behind a
   * mountain can appear. Colour carries distance (aerial haze) and the
   * along-ray slope is lit from the north-west, which is what makes the
   * landscape read as relief rather than flat silhouettes.
   */
  _fillTerrain(ctx, w, h, basis, focal) {
    const H = this.horizon;
    const heading = headingFromBasis(basis.f, basis.u);
    const halfDiag = Math.atan(Math.hypot(w, h) / 2 / focal) * RAD;
    const half = Math.min(179, halfDiag + 4);

    // One strip per azimuth step, widened when the steps fall below a couple
    // of pixels (zoomed out) so the cost tracks what is actually visible.
    const pxPerStep = focal * H.azStep * DEG;
    const stride = pxPerStep < 1.2 ? 3 : pxPerStep < 2.5 ? 2 : 1;

    const i0 = Math.floor((heading - half) / H.azStep);
    const i1 = Math.ceil((heading + half) / H.azStep);
    const R2 = 2 * EFFECTIVE_EARTH_RADIUS;

    // Light from the north-west, 45° up — a convention for terrain maps.
    const LAZ = 315 * DEG, LEL = 45 * DEG;
    const lx = Math.sin(LAZ) * Math.cos(LEL), ly = Math.cos(LAZ) * Math.cos(LEL), lz = Math.sin(LEL);

    for (let i = i0; i < i1; i += stride) {
      const a = idx(H.n, i);
      const azA = i * H.azStep, azB = (i + stride) * H.azStep;
      const s = H.profStart[a], e = H.profStart[a + 1];
      if (e - s < 2) continue;

      const cosAz = Math.cos(azA * DEG), sinAz = Math.sin(azA * DEG);
      let prevA = null, prevB = null, prevH = null, prevD = null;
      let firstA = null, firstB = null, firstCss = null;

      for (let k = s; k < e; k++) {
        const ang = H.profAng[k], dist = H.profDist[k];
        const pa = projectDir(dirFromAzEl(azA, ang), basis, focal, w, h);
        const pb = projectDir(dirFromAzEl(azB, ang), basis, focal, w, h);
        // Height back out of the apparent angle, for the slope shading.
        const hh = H.obsElev + dist * Math.tan(ang * DEG) + (dist * dist) / R2;

        if (pa && pb && prevA && prevB) {
          const dd = dist - prevD;
          const slope = dd > 1 ? (hh - prevH) / dd : 0;
          // Surface normal for a slope along this azimuth, lit by (lx,ly,lz).
          const nrm = Math.hypot(slope, 1);
          const shade = clamp(((-sinAz * slope * lx - cosAz * slope * ly) / nrm + lz / nrm) * 0.78 + 0.42, 0.16, 1.18);
          const t = clamp(((dist + prevD) / 2) / H.maxDist, 0, 1) ** 0.65;
          const base = mixRGB(TERRAIN_NEAR, TERRAIN_FAR, t);
          const col = mixRGB(base.map(v => v * shade), HAZE, t * 0.46);

          // Fill and stroke with the same colour: adjacent quads otherwise
          // leave hairline gaps where the canvas antialiases both edges.
          const css = `rgb(${col[0] | 0},${col[1] | 0},${col[2] | 0})`;
          ctx.fillStyle = css;
          ctx.strokeStyle = css;
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(prevA.x, prevA.y);
          ctx.lineTo(pa.x, pa.y);
          ctx.lineTo(pb.x, pb.y);
          ctx.lineTo(prevB.x, prevB.y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }

        if (k === s) { firstA = pa; firstB = pb; }
        else if (!firstCss && prevA && pa) firstCss = ctx.fillStyle;

        prevA = pa; prevB = pb; prevH = hh; prevD = dist;
      }

      // Skirt below the nearest visible sample — the ground at your feet.
      // It takes the colour of the segment just above it so the join is
      // invisible; a fixed darkening leaves a hard horizontal seam.
      if (firstA && firstB) {
        ctx.fillStyle = firstCss ?? `rgb(${TERRAIN_NEAR[0]},${TERRAIN_NEAR[1]},${TERRAIN_NEAR[2]})`;
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(firstA.x, firstA.y);
        ctx.lineTo(firstB.x, firstB.y);
        ctx.lineTo(firstB.x, h + 60);
        ctx.lineTo(firstA.x, h + 60);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  // ----- peaks -------------------------------------------------------------------

  _drawPeaks(ctx, P, w, h) {
    const placed = [];
    const hits = [];

    // Label priority: how far a summit stands clear of its surroundings
    // (set in peaks.js) beats raw height — a lone 900 m horn matters more
    // than a bump on a 1400 m plateau.
    const ordered = [...this.peaks].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));

    ctx.textAlign = 'center';
    for (const p of ordered) {
      const s = P(dirFromAzEl(p.az, p.angle));
      if (!s || s.x < -30 || s.x > w + 30 || s.y < -20 || s.y > h + 20) continue;

      hits.push({ peak: p, x: s.x, y: s.y });

      const name = p.name ?? 'Unnamed peak';
      const sub = `${p.ele != null ? fmtElev(p.ele) : '—'} · ${fmtDist(p.dist)}`;
      ctx.font = '600 12.5px system-ui, sans-serif';
      const wName = ctx.measureText(name).width;
      ctx.font = '11px ui-monospace, Menlo, monospace';
      const bw = Math.max(wName, ctx.measureText(sub).width) + 12;

      const isSel = this.selectedId === p.id;
      // Keep labels clear of the screen edges and of the button columns, so
      // a summit name never ends up unreadable under a control.
      const CHROME = 62, CHROME_TOP = 150;
      let lx = clamp(s.x, bw / 2 + 8, w - bw / 2 - 8);
      let ly = s.y - 54;
      if (ly < CHROME_TOP && (lx + bw / 2 > w - CHROME || lx - bw / 2 < CHROME)) ly = s.y + 22;
      if (ly < 8) ly = s.y + 22;
      if (lx + bw / 2 > w - CHROME) lx = w - CHROME - bw / 2 - 4;
      if (lx - bw / 2 < 8) lx = bw / 2 + 8;
      const box = { x: lx - bw / 2, y: ly, w: bw, h: 36 };
      const collides = placed.some(o =>
        box.x < o.x + o.w && box.x + box.w > o.x &&
        box.y < o.y + o.h && box.y + box.h > o.y);
      if (collides && !isSel) continue;
      placed.push(box);

      const col = isSel ? '#f5a353' : SNOW + '0.95)';

      // Summit marker: a small filled triangle sitting on the point.
      ctx.fillStyle = col;
      ctx.strokeStyle = INK + '0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - 1);
      ctx.lineTo(s.x + 5.5, s.y + 8);
      ctx.lineTo(s.x - 5.5, s.y + 8);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Leader from the summit to wherever the label ended up.
      ctx.strokeStyle = SNOW + '0.4)';
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - 2);
      ctx.lineTo(lx, box.y + (box.y < s.y ? box.h + 2 : -6));
      ctx.stroke();

      if (isSel) {
        ctx.fillStyle = INK + '0.62)';
        ctx.strokeStyle = 'rgba(245,163,83,0.55)';
        roundRect(ctx, box.x - 3, box.y - 3, box.w + 6, box.h + 4, 8);
        ctx.fill();
        ctx.stroke();
      }

      ctx.lineWidth = 3;
      ctx.strokeStyle = INK + '0.72)';
      ctx.fillStyle = col;
      ctx.font = '600 12.5px system-ui, sans-serif';
      if (!isSel) ctx.strokeText(name, lx, box.y + 13);
      ctx.fillText(name, lx, box.y + 13);
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.fillStyle = SNOW + '0.9)';
      if (!isSel) ctx.strokeText(sub, lx, box.y + 28);
      ctx.fillText(sub, lx, box.y + 28);
    }
    return hits;
  }

  // ----- instruments ---------------------------------------------------------------

  /**
   * Compass ribbon, anchored to the world.
   *
   * Ticks are projected on the meridian of each azimuth, so they sit exactly
   * above the terrain that bears that direction and tilt correctly when the
   * phone is rolled. The ribbon rides the true horizon (elevation 0); when
   * you aim steeply up or down and the horizon leaves the frame, it pins to
   * a fixed angle below/above the aim and goes dashed — still exact in
   * azimuth, just no longer sitting on the horizon.
   */
  _drawCompass(ctx, w, h, P, heading, pitch, hfov) {
    const limit = Math.min(26, hfov * 0.36);
    const eComp = clamp(0, pitch - limit, pitch + limit);
    const pinned = Math.abs(eComp) > 0.05;
    const span = Math.min(90, hfov / 2 + 16);

    const ticks = [];
    const first = Math.ceil((heading - span) / 5) * 5;
    for (let az = first; az <= heading + span; az += 5) {
      const base = P(dirFromAzEl(az, eComp));
      const up = P(dirFromAzEl(az, eComp + 1.2));
      if (!base || !up) continue;
      let ux = up.x - base.x, uy = up.y - base.y;
      const L = Math.hypot(ux, uy) || 1;
      ticks.push({ az: wrap360(az), x: base.x, y: base.y, ux: ux / L, uy: uy / L });
    }
    if (ticks.length < 2) return;

    // The ribbon itself: solid when it is the real horizon, dashed when pinned.
    ctx.save();
    ctx.setLineDash(pinned ? [5, 6] : []);
    ctx.strokeStyle = SNOW + (pinned ? '0.3)' : '0.42)');
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(ticks[0].x, ticks[0].y);
    for (const t of ticks) ctx.lineTo(t.x, t.y);
    ctx.stroke();
    ctx.restore();

    // Text follows the ribbon so it stays parallel to the horizon.
    const a0 = ticks[0], a1 = ticks[ticks.length - 1];
    let rot = Math.atan2(a1.y - a0.y, a1.x - a0.x);
    if (Math.cos(rot) < 0) rot += Math.PI;

    ctx.textAlign = 'center';
    for (const t of ticks) {
      const major = t.az % 45 === 0, mid = t.az % 15 === 0;
      const len = major ? 13 : mid ? 8 : 5;
      ctx.strokeStyle = major ? 'rgba(245,163,83,0.95)' : SNOW + '0.55)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(t.x, t.y);
      ctx.lineTo(t.x - t.ux * len, t.y - t.uy * len);
      ctx.stroke();

      if (!major) continue;
      ctx.save();
      ctx.translate(t.x - t.ux * (len + 11), t.y - t.uy * (len + 11));
      ctx.rotate(rot);
      ctx.font = '700 11.5px system-ui, sans-serif';
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK + '0.7)';
      ctx.fillStyle = SNOW + '0.96)';
      ctx.strokeText(cardinal(t.az), 0, 0);
      ctx.fillText(cardinal(t.az), 0, 0);
      ctx.restore();
    }
  }

  /**
   * Pitch ladder: elevation-angle ticks on a real meridian near the left
   * edge. Because it is projected like everything else, it tilts with roll
   * and tells you how high above the horizontal you are actually aiming.
   */
  _drawLadder(ctx, w, h, P, heading, pitch, hfov) {
    const azLad = heading - hfov * 0.39;
    const lo = Math.max(-80, Math.round((pitch - 24) / 5) * 5);
    const hi = Math.min(85, Math.round((pitch + 24) / 5) * 5);

    ctx.textAlign = 'left';
    for (let e = lo; e <= hi; e += 5) {
      const base = P(dirFromAzEl(azLad, e));
      const side = P(dirFromAzEl(azLad + 1.2, e));
      if (!base || !side) continue;
      if (base.x < -40 || base.x > w + 40 || base.y < -20 || base.y > h + 20) continue;
      let sx = side.x - base.x, sy = side.y - base.y;
      const L = Math.hypot(sx, sy) || 1;
      sx /= L; sy /= L;

      const zero = e === 0, major = e % 10 === 0;
      const len = zero ? 26 : major ? 16 : 8;
      ctx.strokeStyle = zero ? 'rgba(245,163,83,0.9)' : SNOW + (major ? '0.6)' : '0.35)');
      ctx.lineWidth = zero ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(base.x, base.y);
      ctx.lineTo(base.x + sx * len, base.y + sy * len);
      ctx.stroke();

      if (!major) continue;
      ctx.save();
      ctx.translate(base.x + sx * (len + 5), base.y + sy * (len + 5));
      ctx.rotate(Math.atan2(sy, sx));
      ctx.font = '600 10.5px ui-monospace, Menlo, monospace';
      ctx.lineWidth = 3;
      ctx.strokeStyle = INK + '0.7)';
      ctx.fillStyle = zero ? 'rgba(245,163,83,0.95)' : SNOW + '0.8)';
      ctx.strokeText(`${e}°`, 0, 3.5);
      ctx.fillText(`${e}°`, 0, 3.5);
      ctx.restore();
    }
  }

  /** Legend making the distance colour-grading readable. */
  _drawLegend(ctx, w, h) {
    const H = this.horizon;
    const bw = 88, bh = 5;
    const x = 14, y = h - 26;
    const g = ctx.createLinearGradient(x, 0, x + bw, 0);
    for (let i = 0; i <= 8; i++) g.addColorStop(i / 8, distColor((i / 8) * H.maxDist, H.maxDist, 0.95));
    ctx.fillStyle = INK + '0.45)';
    roundRect(ctx, x - 6, y - 13, bw + 12, bh + 26, 8);
    ctx.fill();
    ctx.fillStyle = g;
    roundRect(ctx, x, y, bw, bh, 2.5);
    ctx.fill();
    ctx.font = '9.5px ui-monospace, Menlo, monospace';
    ctx.fillStyle = SNOW + '0.75)';
    ctx.textAlign = 'left';
    ctx.fillText('near', x, y - 5);
    ctx.textAlign = 'right';
    ctx.fillText(fmtDist(H.maxDist), x + bw, y - 5);
  }

  _drawCrosshair(ctx, w, h) {
    const on = this.selectedId !== null;
    ctx.strokeStyle = on ? 'rgba(245,163,83,0.95)' : SNOW + '0.8)';
    ctx.lineWidth = on ? 1.8 : 1.2;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, on ? 6 : 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = SNOW + '0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(w / 2 - 11, h / 2); ctx.lineTo(w / 2 - 6, h / 2);
    ctx.moveTo(w / 2 + 6, h / 2);  ctx.lineTo(w / 2 + 11, h / 2);
    ctx.moveTo(w / 2, h / 2 - 11); ctx.lineTo(w / 2, h / 2 - 6);
    ctx.moveTo(w / 2, h / 2 + 6);  ctx.lineTo(w / 2, h / 2 + 11);
    ctx.stroke();
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, r); return; }
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
