// ---------------------------------------------------------------------------
// Renderer.
//
// A single 2D canvas draws everything: the terrain skyline projected through
// a true pinhole camera model (so pitch/roll/yaw all behave), inner ridge
// lines, peak markers + decluttered labels, a compass ribbon, and — in
// virtual mode — a layered panorama instead of the camera feed.
//
// Signature element: the skyline is colour-graded by distance, sunrise-amber
// for nearby ridges fading to glacial blue far away. The colour *is*
// information: it tells you how far each piece of the horizon is.
// ---------------------------------------------------------------------------

import { DEG, RAD, angDiff, cardinal, dirFromAzEl, fmtDist, fmtElev, lerp, wrap360 } from './geo.js';
import { horizonInfoAt } from './horizon.js';

const NEAR_RGB = [245, 163, 83];   // --accent
const FAR_RGB  = [127, 180, 217];  // --far

// Virtual-mode layer fills, nearest → farthest.
const BAND_FILLS = ['#26344c', '#3a4c68', '#546c8b', '#7e97b3'];
const SKY_TOP = '#6ea7dd', SKY_MID = '#b9d3ec', SKY_HORIZON = '#eef0ea';

function distColor(dist, maxDist, alpha = 1) {
  const t = Math.min(1, Math.max(0, dist / maxDist)) ** 0.7;
  const r = Math.round(lerp(NEAR_RGB[0], FAR_RGB[0], t));
  const g = Math.round(lerp(NEAR_RGB[1], FAR_RGB[1], t));
  const b = Math.round(lerp(NEAR_RGB[2], FAR_RGB[2], t));
  return `rgba(${r},${g},${b},${alpha})`;
}

/** Which slice of the 360° horizon arrays covers the current view (+margin). */
function azRangeFor(H, heading, hfov) {
  const half = Math.min(178, hfov / 2 + 24);
  const i0 = Math.floor(wrap360(heading - half) / H.azStep);
  const count = Math.ceil((2 * half) / H.azStep);
  return { i0, count };
}

/**
 * Project the skyline into screen space for a given camera basis.
 * Pure function — used by the renderer every frame and by auto-align
 * (align.js) to compare the drawn contour against the camera image.
 * Returns an array of { x, y, dist } points with null gaps behind the camera.
 */
export function projectSkylinePoints(horizon, basis, focal, w, h) {
  const heading = wrap360(Math.atan2(basis.f.x, basis.f.y) * RAD);
  const hfov = 2 * Math.atan((w / 2) / focal) * RAD;
  const { i0, count } = azRangeFor(horizon, heading, hfov);
  const pts = [];
  for (let k = 0; k <= count; k++) {
    const i = ((i0 + k) % horizon.n + horizon.n) % horizon.n;
    const d = dirFromAzEl(i * horizon.azStep, horizon.skyline[i]);
    const cz = d.x * basis.f.x + d.y * basis.f.y + d.z * basis.f.z;
    if (cz <= 0.02) { pts.push(null); continue; }
    const cx = d.x * basis.r.x + d.y * basis.r.y + d.z * basis.r.z;
    const cy = d.x * basis.u.x + d.y * basis.u.y + d.z * basis.u.z;
    pts.push({
      x: w / 2 + (cx / cz) * focal,
      y: h / 2 - (cy / cz) * focal,
      dist: horizon.skyDist[i],
    });
  }
  return pts;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.horizon = null;
    this.peaks = [];
    this.selectedId = null;
    this._labelBoxes = [];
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

  /**
   * Draw one frame. Returns what sits under the crosshair (peak / ridge / null)
   * plus current screen positions of peaks (for tap hit-testing).
   */
  render({ basis, focal, mode, settings }) {
    const { w, h } = this._resize();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, w, h);

    const proj = (dir) => {
      const cz = dir.x * basis.f.x + dir.y * basis.f.y + dir.z * basis.f.z;
      if (cz <= 0.02) return null;
      const cx = dir.x * basis.r.x + dir.y * basis.r.y + dir.z * basis.r.z;
      const cy = dir.x * basis.u.x + dir.y * basis.u.y + dir.z * basis.u.z;
      return { x: w / 2 + (cx / cz) * focal, y: h / 2 - (cy / cz) * focal, z: cz };
    };

    const heading = wrap360(Math.atan2(basis.f.x, basis.f.y) * RAD);
    const hfov = 2 * Math.atan((w / 2) / focal) * RAD;

    if (mode === 'virtual') this._drawSky(ctx, w, h, proj, heading);

    let center = null;
    if (this.horizon) {
      const pts = projectSkylinePoints(this.horizon, basis, focal, w, h);
      if (mode === 'virtual') this._fillBands(ctx, w, h, proj, heading, hfov);
      if (settings.showRidges) this._drawInnerRidges(ctx, proj, heading, hfov);
      this._strokeSkyline(ctx, pts, mode);
      center = this._centerTarget(heading);
    }

    const peakHits = settings.showLabels ? this._drawPeaks(ctx, proj, w, h) : [];
    this._drawCompass(ctx, w, h, heading, focal);
    this._drawCrosshair(ctx, w, h);

    return { center, peakHits, heading, hfov };
  }

  // ----- skyline --------------------------------------------------------------

  _azRange(heading, hfov) {
    return azRangeFor(this.horizon, heading, hfov);
  }

  _strokeSkyline(ctx, pts, mode) {
    const H = this.horizon;
    ctx.lineWidth = mode === 'ar' ? 2.6 : 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Soft dark under-stroke for contrast against bright sky.
    if (mode === 'ar') {
      ctx.strokeStyle = 'rgba(8,12,20,0.55)';
      ctx.lineWidth = 5;
      this._path(ctx, pts);
      ctx.stroke();
      ctx.lineWidth = 2.6;
    }

    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      if (!a || !b) continue;
      ctx.strokeStyle = distColor((a.dist + b.dist) / 2, H.maxDist, mode === 'ar' ? 0.95 : 0.9);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }

  _path(ctx, pts) {
    ctx.beginPath();
    let pen = false;
    for (const p of pts) {
      if (!p) { pen = false; continue; }
      if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
      else ctx.lineTo(p.x, p.y);
    }
  }

  _drawInnerRidges(ctx, proj, heading, hfov) {
    const H = this.horizon;
    const { i0, count } = this._azRange(heading, hfov);
    ctx.lineWidth = 1.4;
    ctx.lineCap = 'round';

    for (let b = 0; b < H.bands.length - 1; b++) {
      const midDist = (b === 0 ? 0.5 : 0.5 * (H.bandEdges[b - 1] + H.bandEdges[b]));
      ctx.strokeStyle = distColor(b === 0 ? H.bandEdges[0] * 0.5 : midDist, H.maxDist, 0.5);
      ctx.beginPath();
      let pen = false;
      for (let k = 0; k <= count; k++) {
        const i = ((i0 + k) % H.n + H.n) % H.n;
        const ang = H.bands[b][i];
        const isRidge = ang < H.skyline[i] - 0.04 &&
                        (b === 0 || ang > H.bands[b - 1][i] + 0.04) &&
                        ang > -20;
        if (!isRidge) { pen = false; continue; }
        const p = proj(dirFromAzEl(i * H.azStep, ang));
        if (!p) { pen = false; continue; }
        if (!pen) { ctx.moveTo(p.x, p.y); pen = true; }
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
    }
  }

  // ----- virtual panorama -------------------------------------------------------

  _drawSky(ctx, w, h, proj, heading) {
    // Where does elevation-angle 0 sit on screen? Sample straight ahead.
    const p0 = proj(dirFromAzEl(heading, 0));
    const yh = p0 ? p0.y : h * 0.55;
    const g = ctx.createLinearGradient(0, 0, 0, Math.max(yh, 1));
    g.addColorStop(0, SKY_TOP);
    g.addColorStop(0.72, SKY_MID);
    g.addColorStop(1, SKY_HORIZON);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  _fillBands(ctx, w, h, proj, heading, hfov) {
    const H = this.horizon;
    const { i0, count } = this._azRange(heading, hfov);

    // Farthest first, nearest painted over it.
    for (let b = H.bands.length - 1; b >= 0; b--) {
      const line = H.bands[b];
      ctx.fillStyle = BAND_FILLS[Math.min(b, BAND_FILLS.length - 1)];
      ctx.beginPath();
      let first = null, last = null;
      for (let k = 0; k <= count; k++) {
        const i = ((i0 + k) % H.n + H.n) % H.n;
        const p = proj(dirFromAzEl(i * H.azStep, Math.max(line[i], -8)));
        if (!p) continue;
        if (!first) { ctx.moveTo(p.x, p.y); first = p; }
        else ctx.lineTo(p.x, p.y);
        last = p;
      }
      if (!first) continue;
      ctx.lineTo(last.x, h + 40);
      ctx.lineTo(first.x, h + 40);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ----- peaks -------------------------------------------------------------------

  _drawPeaks(ctx, proj, w, h) {
    const H = this.horizon;
    const placed = [];
    const hits = [];

    const ordered = [...this.peaks].sort((a, b) =>
      (b.onSkyline - a.onSkyline) || ((b.ele ?? 0) - (a.ele ?? 0)));

    ctx.textAlign = 'center';
    for (const p of ordered) {
      const s = proj(dirFromAzEl(p.az, p.angle));
      if (!s || s.x < -30 || s.x > w + 30 || s.y < -20 || s.y > h + 20) continue;

      hits.push({ peak: p, x: s.x, y: s.y });

      const name = p.name ?? 'Unnamed peak';
      const sub = `${p.ele != null ? fmtElev(p.ele) : '—'} · ${fmtDist(p.dist)}`;
      ctx.font = '600 12.5px system-ui, sans-serif';
      const wName = ctx.measureText(name).width;
      ctx.font = '11px ui-monospace, Menlo, monospace';
      const wSub = ctx.measureText(sub).width;
      const bw = Math.max(wName, wSub) + 10;

      const box = { x: s.x - bw / 2, y: s.y - 52, w: bw, h: 34 };
      const collides = placed.some(o =>
        box.x < o.x + o.w && box.x + box.w > o.x &&
        box.y < o.y + o.h && box.y + box.h > o.y);
      const isSel = this.selectedId === p.id;
      if (collides && !isSel) continue; // declutter: lower-priority label yields
      placed.push(box);

      const col = isSel ? '#f5a353' : 'rgba(238,243,248,0.95)';

      // marker chevron on the summit
      ctx.strokeStyle = col;
      ctx.lineWidth = isSel ? 2.4 : 1.8;
      ctx.beginPath();
      ctx.moveTo(s.x - 6, s.y + 7);
      ctx.lineTo(s.x, s.y);
      ctx.lineTo(s.x + 6, s.y + 7);
      ctx.stroke();

      // leader
      ctx.strokeStyle = 'rgba(238,243,248,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(s.x, s.y - 2);
      ctx.lineTo(s.x, s.y - 16);
      ctx.stroke();

      // text with dark halo
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(8,12,20,0.75)';
      ctx.fillStyle = col;
      ctx.font = '600 12.5px system-ui, sans-serif';
      ctx.strokeText(name, s.x, box.y + 13);
      ctx.fillText(name, s.x, box.y + 13);
      ctx.font = '11px ui-monospace, Menlo, monospace';
      ctx.fillStyle = 'rgba(210,222,234,0.92)';
      ctx.strokeText(sub, s.x, box.y + 27);
      ctx.fillText(sub, s.x, box.y + 27);
    }
    return hits;
  }

  // ----- HUD chrome ----------------------------------------------------------------

  _drawCompass(ctx, w, h, heading, focal) {
    const y = 14 + (window.visualViewport ? 0 : 0) + 34; // below the safe area pill row
    const pxPerDeg = focal * DEG;
    ctx.textAlign = 'center';

    for (let az = 0; az < 360; az += 5) {
      const d = angDiff(az, heading);
      if (Math.abs(d) > 55) continue;
      const x = w / 2 + d * pxPerDeg;
      if (x < 8 || x > w - 8) continue;
      const major = az % 45 === 0, mid = az % 15 === 0;
      ctx.strokeStyle = major ? 'rgba(245,163,83,0.95)' : 'rgba(238,243,248,0.55)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + (major ? 12 : mid ? 8 : 5));
      ctx.stroke();
      if (major) {
        ctx.fillStyle = 'rgba(238,243,248,0.95)';
        ctx.font = '700 11px system-ui, sans-serif';
        ctx.fillText(cardinal(az), x, y + 26);
      }
    }
    // center caret + numeric heading
    ctx.fillStyle = '#f5a353';
    ctx.beginPath();
    ctx.moveTo(w / 2 - 5, y - 4);
    ctx.lineTo(w / 2 + 5, y - 4);
    ctx.lineTo(w / 2, y + 2);
    ctx.closePath();
    ctx.fill();
    ctx.font = '700 12px ui-monospace, Menlo, monospace';
    ctx.fillStyle = 'rgba(238,243,248,0.95)';
    ctx.fillText(`${Math.round(heading)}°`, w / 2, y + 42);
  }

  _drawCrosshair(ctx, w, h) {
    ctx.strokeStyle = 'rgba(238,243,248,0.8)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(w / 2 - 10, h / 2); ctx.lineTo(w / 2 - 5, h / 2);
    ctx.moveTo(w / 2 + 5, h / 2);  ctx.lineTo(w / 2 + 10, h / 2);
    ctx.stroke();
  }

  // ----- crosshair target ------------------------------------------------------------

  _centerTarget(heading) {
    // What is the crosshair pointing at? (peak proximity is resolved in main
    // via peakHits; here we answer for the bare ridge.)
    const info = horizonInfoAt(this.horizon, heading);
    return { type: 'ridge', az: heading, ...info };
  }
}
