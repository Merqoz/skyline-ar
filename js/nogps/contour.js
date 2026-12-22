// ---------------------------------------------------------------------------
// The camera contour: the skyline as the camera sees it — the green line.
//
// Every fraction of a second one picture is taken from the camera, the
// ridge line is found in it (skyline.js, the detector plug-in), and each
// point is turned into a direction in the world — azimuth and elevation —
// through the way the phone is held. Drawn with the same projection as the
// computed contour, the two lines can be compared by eye:
//
//   · on top of each other: you are where the app thinks you are;
//   · the camera line shifted sideways as a whole: the compass is off;
//   · near ridges and far ones out of step with each other: the position
//     is off — that is what a fix measures and corrects.
//
// The same readings feed the fixes (track.js), so a fix costs no extra
// picture. Pure but for captureFrame (a canvas) and the clock.
// ---------------------------------------------------------------------------

import { captureFrame } from '../align.js';
import { horizonAngleAt } from '../horizon.js';
import { NOGPS } from './config.js';
import { detectors, dirPixel, measureSkyline } from './skyline.js';

const RAD = 180 / Math.PI;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap360 = (d) => ((d % 360) + 360) % 360;

/** The camera's heading (° true) from its pose. */
export const headingOf = (basis) => wrap360(Math.atan2(basis.f.x, basis.f.y) * RAD);

/**
 * Rows of the analysis picture to look for the skyline in: from a little
 * above the highest the computed skyline goes, across what the picture
 * shows (with the compass's slack), to a little below its lowest.
 */
export function bandFromHorizon(horizon, cam, W, H, { bandDeg = NOGPS.bandDeg, slackDeg = NOGPS.headingSpanDeg } = {}) {
  const heading = headingOf(cam.basis);
  const half = Math.atan((cam.viewW / 2) / cam.focal) * RAD + slackDeg;
  let lo = Infinity, hi = -Infinity;
  for (let a = -half; a <= half; a += 0.5) {
    const v = horizonAngleAt(horizon, heading + a);
    if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  }
  if (!Number.isFinite(lo)) return { top: 4, bottom: H - 6 };
  const top = dirPixel(cam, W, H, heading, hi + bandDeg);
  const bottom = dirPixel(cam, W, H, heading, lo - bandDeg);
  return {
    top: clamp(top ? Math.round(top.row) : 4, 4, H - 6),
    bottom: clamp(bottom ? Math.round(bottom.row) : H - 6, 4, H - 6),
  };
}

/**
 * How well the camera line lies on the computed one: the median of the
 * differences in elevation (degrees, camera minus computed) at the camera
 * line's azimuths, and the median of their sizes once that common offset is
 * taken out (what is left is the shape — the position). Null with too few
 * points to say.
 */
export function agreement(meas, horizon) {
  if (!meas?.n || !horizon) return null;
  const d = [];
  for (let i = 0; i < meas.n; i++) {
    const v = horizonAngleAt(horizon, meas.az[i]);
    if (Number.isFinite(v)) d.push(meas.el[i] - v);
  }
  if (d.length < 8) return null;
  const med = (a) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const offset = med(d);
  const shape = med(d.map(v => Math.abs(v - offset)));
  return { offset, shape, spread: med(d.map(Math.abs)), n: d.length };
}

export class CameraContour {
  constructor(api, cfg = NOGPS) {
    this.api = api;
    this.cfg = cfg;
    this.visible = true;        // the green line on the view
    this.wanted = false;        // read even when not drawn (a tracking session needs the readings)
    this.detector = 'sky';         // skyline.js: the detector plug-in by name
    this.latest = null;         // { az, el, s, n, frac, t, agree }
    this.busy = false;
    this.timer = 0;
    this.reads = 0;
  }

  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => { this.read().catch((e) => console.warn('[nogps] contour', e)); }, this.cfg.contourEveryMs);
  }

  stop() { clearInterval(this.timer); this.timer = 0; this.latest = null; }

  /** Is the reading in hand recent enough to draw or to use? */
  fresh(maxAge = this.cfg.contourMaxAgeS) {
    return !!this.latest && this.api.now() - this.latest.t <= maxAge;
  }

  /** Read the skyline in the picture the camera shows now. Resolves to the reading, or null. */
  async read({ force = false } = {}) {
    if (this.busy || (!force && !this.visible && !this.wanted)) return null;
    const cam = this.api.camera?.();
    const horizon = this.api.horizon?.();
    if (!cam || !horizon) { if (this.latest) { this.latest = null; this.api.invalidate?.(); } return null; }
    this.busy = true;
    try {
      const img = cam.image ?? captureFrame(cam.video, cam.viewW, cam.viewH, 360, cam.zoom ?? 1);
      if (!img) return null;
      const spec = { basis: cam.basis, focal: cam.focal, viewW: cam.viewW, viewH: cam.viewH };
      const band = bandFromHorizon(horizon, spec, img.width, img.height, { bandDeg: this.cfg.bandDeg, slackDeg: this.cfg.headingSpanDeg });
      const meas = await measureSkyline(img, spec, band, detectors[this.detector] ?? detectors.sky);
      meas.t = this.api.now();
      meas.cols = img.width;
      meas.agree = agreement(meas, horizon);
      this.latest = meas;
      this.reads++;
      this.api.invalidate?.();
      return meas;
    } finally {
      this.busy = false;
    }
  }

  /**
   * After a fix has turned the view by `deg` (the compass error it
   * measured), the reading in hand was made with the old heading: turn it
   * too, so the green line stays on the ridge in the picture until the next
   * reading.
   */
  turn(deg) {
    const m = this.latest;
    if (!m || !Number.isFinite(deg) || !deg) return;
    for (let i = 0; i < m.n; i++) m.az[i] = wrap360(m.az[i] + deg);
    const horizon = this.api.horizon?.();
    if (horizon) m.agree = agreement(m, horizon);
  }
}

export const CONTOUR_GREEN = 'rgba(92, 226, 140,';

/**
 * Draw a reading on the view: one green line through its points, broken
 * where the detector found no skyline. P(dir) projects a world direction to
 * the screen (renderer.js), so the line stays on the landscape as the phone
 * turns, exactly as the computed contour does.
 */
export function drawContour(ctx, P, meas, dirFromAzEl, { alpha = 1 } = {}) {
  if (!meas?.n) return 0;
  const runs = [];
  let run = [];
  let prevAz = null;
  for (let i = 0; i < meas.n; i++) {
    const p = P(dirFromAzEl(meas.az[i], meas.el[i]));
    // A gap in the columns (no skyline found there) or a point behind the
    // camera ends a run.
    const jump = prevAz != null && Math.abs(((meas.az[i] - prevAz + 540) % 360) - 180) > 1.2;
    if (!p || jump) { if (run.length > 1) runs.push(run); run = []; }
    if (p) run.push(p);
    prevAz = meas.az[i];
  }
  if (run.length > 1) runs.push(run);
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (const [w, style] of [[4.6, `rgba(4, 24, 12, ${0.55 * alpha})`], [2.2, `${CONTOUR_GREEN} ${0.95 * alpha})`]]) {
    ctx.lineWidth = w;
    ctx.strokeStyle = style;
    for (const r of runs) {
      ctx.beginPath();
      ctx.moveTo(r[0].x, r[0].y);
      for (let k = 1; k < r.length; k++) ctx.lineTo(r[k].x, r[k].y);
      ctx.stroke();
    }
  }
  ctx.restore();
  return runs.length;
}
