// ---------------------------------------------------------------------------
// Align by itself — and the Align button, which does the same at once.
//
// In the camera view, while the phone is held steady and the switch is on
// (Settings → Camera and compass → Align by itself), the camera picture is
// read about twice a second and matched against the drawn skyline
// (skyfinder.js). A match only counts when it is sure, and only moves the
// view when it agrees with the matches before it (align.js AlignFilter):
// one cloud, one tree, one bad frame cannot pull the names off their
// summits. Corrections are eased in over a fraction of a second, so the
// names glide rather than jump. Dragging the view by hand pauses it for a
// while; the drag is the new starting point.
//
// Locked, it looks only a few degrees either side and less often (the
// compass drifts slowly); set aside more than once, it looks wide again.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { DEG, clamp } from '../geo.js';
import { OrientationTracker } from '../sensors.js';
import { AlignFilter, captureFrame, drawnRows } from '../align.js';
import { alignToSkyline, predicted } from '../skyfinder.js';
import { projectSkylinePoints } from '../renderer.js';
import { $, app, camera, canvas, ui } from './state.js';
import { focalPx, invalidate } from './loop.js';

const FRAME_W = 320;            // the analysis picture's width
const WIDE = { yaw: 15, pitch: 5 };
const PAUSE_AFTER_DRAG_MS = 8000;

const yawF = new AlignFilter({ q: 0.02, agree: 0.8 });
const pitchF = new AlignFilter({ q: 0.01, agree: 0.6 });
let timer = 0, lastAt = 0, lastSensor = null, steadySince = 0, lastLock = 0, announced = false, busy = false;

/** Tests may hand frames in instead of the camera (() => ImageData); `last` is the latest match. */
export const alignHooks = { frameSource: null, last: null };

/** What the Align button shows: off, searching, locked or paused. */
function setState(st) {
  const b = $('btnAlign');
  if (b.dataset.auto === st) return;
  b.dataset.auto = st;
  b.title = st === 'locked' ? 'Aligned by itself to the skyline: tap to align again now'
    : st === 'searching' ? 'Looking for the skyline to align by itself: tap to align now'
    : st === 'paused' ? 'Align by itself waits after your drag: tap to align now'
    : 'Snap the contour to the real ridge';
}

function usable() {
  return app.running && app.mode === 'ar' && !!app.horizon && !!camera.stream &&
    app.tracker instanceof OrientationTracker && document.visibilityState === 'visible';
}

/**
 * One picture, matched. Returns the skyfinder result with the manual
 * corrections as they were when the picture was taken, or null.
 */
function measure(widths) {
  const vw = canvas.clientWidth, vh = canvas.clientHeight;
  const img = alignHooks.frameSource ? alignHooks.frameSource() : captureFrame(camera.video, vw, vh, FRAME_W);
  if (!img) return null;
  const focal = focalPx();
  const ppd = focal * DEG * (img.width / vw);                 // px per degree at analysis scale
  const ext = Math.ceil(widths.yaw * ppd) + 4;
  const basis = app.tracker.getBasis();
  const pts = projectSkylinePoints(app.horizon, basis, focal, vw, vh, widths.yaw + 1);
  const { y, w } = drawnRows(pts, vw, img.width, ext);
  const res = alignToSkyline(img, predicted(y, w, ext), ppd, { yawDeg: widths.yaw, pitchDeg: widths.pitch });
  return { ...res, yaw0: app.tracker.manualYaw, pitch0: app.tracker.manualPitch, img, ppd };
}

const yawVar = (r) => Math.max(0.15, r.sigmaYawDeg, 0.7 * r.rmsDeg) ** 2;
const pitchVar = (r) => Math.max(0.12, r.sigmaPitchDeg, 0.7 * r.rmsDeg) ** 2;

/**
 * The phone held still enough to trust a picture taken now? Measured on the
 * camera's own forward and up directions — the raw angles swing wildly with
 * the phone upright, which is just how it is held to look at mountains.
 */
function steady(now) {
  const { f, u } = app.tracker.rawDirections();
  const cur = { f: { ...f }, u: { ...u }, at: now };
  const prev = lastSensor;
  lastSensor = cur;
  if (!prev) return false;
  const dt = Math.max(0.05, (now - prev.at) / 1000);
  const ang = (a, b) => Math.acos(clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1)) / DEG;
  const rate = (ang(cur.f, prev.f) + ang(cur.u, prev.u)) / dt;
  if (rate > 12) { steadySince = 0; return false; }
  if (!steadySince) steadySince = now;
  return now - steadySince > 300;
}

function tick() {
  const now = performance.now();
  if (settings.autoAlign === false || !usable()) { setState('off'); lastSensor = null; return; }
  if (now - (app.alignTouchedAt ?? -1e9) < PAUSE_AFTER_DRAG_MS) {
    setState('paused');
    // the drag is the new starting point
    yawF.reset(app.tracker.manualYaw, 0.6);
    pitchF.reset(app.tracker.manualPitch, 0.4);
    yawF.locked = false; pitchF.locked = false;
    return;
  }
  const isSteady = steady(now);
  const every = yawF.locked && yawF.out.length === 0 ? 1000 : 500;
  if (!isSteady || busy || now - lastAt < every) {
    if (!yawF.locked) setState('searching');
    return;
  }
  const dt = (now - lastAt) / 1000;
  lastAt = now;
  yawF.predict(dt); pitchF.predict(dt);
  // locked and agreeing: look near; otherwise look wide
  const near = yawF.locked && yawF.out.length === 0;
  const widths = near
    ? { yaw: clamp(4 * yawF.sigma + 1.5, 3, WIDE.yaw), pitch: clamp(4 * pitchF.sigma + 1, 2, WIDE.pitch) }
    : WIDE;
  busy = true;
  let r = null;
  try { r = measure(widths); } catch (e) { console.warn('[SkylineAR] align by itself:', e); }
  busy = false;
  alignHooks.last = r && { ...r, y: undefined, conf: undefined, img: undefined, at: now };
  if (!r) return;
  if (r.ok) pitchF.update(r.pitch0 + r.pitchDeg, pitchVar(r));
  const verdict = r.yawOk ? yawF.update(r.yaw0 + r.yawDeg, yawVar(r)) : 'skip';
  if (verdict === 'init' || verdict === 'accept' || verdict === 'reset') lastLock = now;
  if (verdict === 'init' && !announced) {
    announced = true;
    ui.toast('Aligned to the skyline by itself.', { ttl: 2500 });
  }
  setState(yawF.locked && now - lastLock < 12000 ? 'locked' : 'searching');
}

/**
 * Ease the view toward the filter's estimates: called every frame with the
 * seconds since the last. Names glide over ~⅓ s instead of jumping.
 */
export function easeAlign(dt) {
  if (settings.autoAlign === false || !usable() || $('btnAlign').dataset.auto === 'paused') return;
  const t = app.tracker, k = 1 - Math.exp(-Math.max(0, dt) / 0.35);
  let moved = false;
  if (yawF.locked) {
    const d = yawF.x - t.manualYaw;
    if (Math.abs(d) > 0.005) { t.manualYaw = clamp(t.manualYaw + d * k, -45, 45); moved = true; }
  }
  if (pitchF.locked) {
    const d = pitchF.x - t.manualPitch;
    if (Math.abs(d) > 0.005) { t.manualPitch = clamp(t.manualPitch + d * k, -10, 10); moved = true; }
  }
  if (moved) { ui.setCalReadout(t.manualYaw); invalidate(); }
}

/** Forget what it has learnt (the alignment was reset, or the view left the camera). */
export function resetAutoAlign() {
  yawF.reset(); pitchF.reset();
  lastAt = 0; lastSensor = null; steadySince = 0; lastLock = 0;
  setState(settings.autoAlign === false ? 'off' : 'searching');
}

/** The Align button: match now, look wide, apply at once if sure. */
export function alignNow() {
  if (!usable()) {
    ui.toast('Align needs the live camera view.', { ttl: 3500 });
    return;
  }
  const r = measure(WIDE);
  if (!r) { ui.toast('Camera frame not ready — try again.', { ttl: 3000 }); return; }
  const t = app.tracker;
  if (r.yawOk) {
    t.manualYaw = clamp(r.yaw0 + r.yawDeg, -45, 45);
    t.manualPitch = clamp(r.pitch0 + r.pitchDeg, -10, 10);
    yawF.reset(t.manualYaw, yawVar(r));
    pitchF.reset(t.manualPitch, pitchVar(r));
    lastLock = performance.now();
    announced = true;
    setState(settings.autoAlign === false ? 'off' : 'locked');
    ui.setCalReadout(t.manualYaw);
    ui.hint(false);
    invalidate();
    ui.toast(`Aligned to the ridge — ${Math.round(r.coverage * 100)}% of the skyline agrees, to ${r.rmsDeg.toFixed(1)}°.`, { ttl: 3500 });
    return;
  }
  if (r.ok && r.reason === 'featureless') {
    t.manualPitch = clamp(r.pitch0 + r.pitchDeg, -10, 10);
    pitchF.reset(t.manualPitch, pitchVar(r));
    invalidate();
    ui.toast('Levelled to the horizon. It is too flat to set the compass by: drag sideways to line it up.', { ttl: 5000 });
    return;
  }
  const why = {
    'no-skyline': 'No drawn skyline in view — point at the mountains first.',
    weak: 'Could not see the skyline clearly (cloud, fog or dark?) — drag to align by hand.',
    ambiguous: 'Two places fit about as well — drag to align by hand.',
    edge: 'The compass seems more than 15° off — drag close by hand, then tap again.',
  }[r.reason] ?? 'No confident match (clouds or foreground clutter?) — drag to align by hand.';
  ui.toast(why, { error: true, ttl: 5000 });
}

/**
 * Save what Align sees, for tuning it: the camera picture (at twice the
 * analysis size), the drawn skyline, the pose and the match, in one JSON file.
 */
export function saveAlignFrame() {
  if (!usable()) { ui.toast('Open the camera view first, and point it at the mountains.', { ttl: 3500 }); return; }
  const vw = canvas.clientWidth, vh = canvas.clientHeight;
  const big = captureFrame(camera.video, vw, vh, FRAME_W * 2);
  const r = measure(WIDE);
  if (!big || !r) { ui.toast('Camera frame not ready — try again.', { ttl: 3000 }); return; }
  const cv = document.createElement('canvas');
  cv.width = big.width; cv.height = big.height;
  cv.getContext('2d').putImageData(big, 0, 0);
  const focal = focalPx();
  const basis = app.tracker.getBasis();
  const pts = projectSkylinePoints(app.horizon, basis, focal, vw, vh, WIDE.yaw + 1);
  const ext = Math.ceil(WIDE.yaw * r.ppd) + 4;
  const rows = drawnRows(pts, vw, FRAME_W, ext);
  const round = (a) => Array.from(a, v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null));
  const doc = {
    kind: 'skylinear-align-frame', version: 1, at: new Date().toISOString(),
    position: app.pos, view: { width: vw, height: vh, vFovDeg: settings.vFovDeg, focal },
    pose: { heading: app.lastResult?.heading, pitch: app.lastResult?.pitch, alpha: app.tracker.alpha, beta: app.tracker.beta, gamma: app.tracker.gamma,
      manualYaw: app.tracker.manualYaw, manualPitch: app.tracker.manualPitch },
    analysis: { width: FRAME_W, height: Math.round(FRAME_W * vh / vw), ppd: r.ppd, ext, drawn: round(rows.y), weight: round(rows.w) },
    match: { ok: r.ok, yawOk: r.yawOk, reason: r.reason, yawDeg: r.yawDeg, pitchDeg: r.pitchDeg, rollDeg: r.rollDeg,
      rmsDeg: r.rmsDeg, coverage: r.coverage, support: r.support, distinct: r.distinct, traced: r.y ? round(r.y) : null },
    image: cv.toDataURL('image/jpeg', 0.92),
  };
  const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `skylinear-frame-${doc.at.replace(/[:.]/g, '-').slice(0, 19)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  ui.toast(r.yawOk ? 'Frame saved — Align would match it.' : `Frame saved — Align would not trust it (${r.reason}).`, { ttl: 3500 });
}

/** Start the loop (main.js, once). */
export function startAutoAlign() {
  clearInterval(timer);
  timer = setInterval(tick, 125);
  setState(settings.autoAlign === false ? 'off' : 'searching');
}
