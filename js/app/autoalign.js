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
// compass drifts slowly); set aside more than once, or missing three times
// in a row, it looks wide again.
//
// How it looks (skyfinder.js): first the line between sky and land, found
// across the whole picture on its own — in each column the first step down
// from the sky, and the clear ones below it as candidates (a cloud's top or
// base can come first); then, while not locked, the terrain's skyline
// fitted to that line like a puzzle piece over ±45° of compass error (and
// the nearer skylines haze leaves, when the full one does not fit clearly),
// each column by whichever candidate fits; then a precise fit of turn, tilt
// and roll to the land of the line as matched. The edge search of before is
// the last try. Every sure match is a known marker: the view is held to it,
// and turning follows the gyroscope rather than the compass (sensors.js).
//
// alignHooks.skyModel is where a small sky-detection network can plug in
// (ImageData → sky probability per pixel): the line is then read from it.
// ---------------------------------------------------------------------------

import { settings } from '../config.js';
import { DEG, clamp, headingFromBasis, pitchFromBasis } from '../geo.js';
import { OrientationTracker } from '../sensors.js';
import { AlignFilter, captureFrame, drawnRows, seenAngles, turnBasis } from '../align.js';
import { alignToSkyline, fitToLine, predicted, puzzleMatch, skyLine } from '../skyfinder.js';
import { sampleHorizon, skylineWithin } from '../horizon.js';
import { projectSkylinePoints } from '../renderer.js';
import { $, app, camera, canvas, renderer, ui } from './state.js';
import { focalPx, invalidate } from './loop.js';

const FRAME_W = 320;            // the analysis picture's width
const WIDE = { yaw: 15, pitch: 5 };        // the edge search's reach (the last try)
const PUZZLE = { yaw: 45, pitch: 4 };      // the wide search's reach
const HAZE_KM = [3, 6, 12];                // nearer skylines tried, for when haze hides the far ridges
const PAUSE_AFTER_DRAG_MS = 8000;
const MARKER_EVERY_MS = 20000;             // a lock that keeps agreeing adds a marker this often

const yawF = new AlignFilter({ q: 0.02, agree: 0.8 });
const pitchF = new AlignFilter({ q: 0.01, agree: 0.6 });
let timer = 0, lastAt = 0, lastSensor = null, steadySince = 0, lastLock = 0, announced = false, busy = false;
let misses = 0;                  // pictures in a row the near look could not match: three, and it looks wide again

/**
 * Tests may hand frames in instead of the camera (frameSource: () =>
 * ImageData). A sky-detection model may plug in (skyModel: ImageData → a
 * Float32Array of sky chances 0–1, one per pixel, or null): the line between
 * sky and land is then read from it. `last` is the latest match; `seen` the
 * line found in it, in view pixels (what Settings → Experimental → Show what
 * Align sees draws).
 */
export const alignHooks = { frameSource: null, skyModel: null, last: null, seen: null };

// The skylines to fit: the full one, and the nearer ones haze leaves (made once per horizon).
const skylineSets = new WeakMap();
function skylines(h) {
  let set = skylineSets.get(h);
  if (set) return set;
  set = [{ id: 'all', h, bias: 0 }];
  if (h.rayH) {
    HAZE_KM.forEach((km, i) => {
      if ((h.maxDist ?? 0) > km * 1500) set.push({ id: `${km} km`, h: skylineWithin(h, km * 1000), bias: 0.03 * (i + 1) });
    });
  }
  skylineSets.set(h, set);
  return set;
}
let lastSkyline = 'all';        // the skyline (full or nearer) the last sure match was on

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
 * Look at one picture: find the line between sky and land, fit the drawn
 * world to it — over ±45° when `wide` (the puzzle), else a few degrees round
 * where it is — and say how far it is off, in the terms the view is corrected
 * in (manualYaw += yawDeg, manualPitch += pitchDeg).
 */
function seeAndFit(img, basis, focal, vw, vh, ppd, wide) {
  const W = img.width, k = W / vw;
  const heading = headingFromBasis(basis.f, basis.u), pitch = pitchFromBasis(basis.f);
  const halfFov = Math.atan((vw / 2) / focal) / DEG;
  const sets = skylines(app.horizon);
  // the rows the line can be in: the terrain's elevations within reach, with room for the tilt and for trees
  const reach = wide ? PUZZLE.yaw : 5;
  let elHi = -90, elLo = 90;
  for (let a = -halfFov - reach; a <= halfFov + reach; a += 0.5) {
    for (const st of sets) {
      const e = sampleHorizon(st.h, heading + a).angle;
      if (e > elHi) elHi = e;
      if (e < elLo) elLo = e;
    }
  }
  const rowOf = (el) => (vh / 2 - focal * Math.tan(clamp(el - pitch, -80, 80) * DEG)) * k;
  const r0 = clamp(rowOf(elHi + 8), img.height * 0.03, img.height * 0.85);
  const r1 = clamp(rowOf(elLo - 6), r0 + 12, img.height * 0.97);
  const tm = { start: performance.now() };
  const sky = alignHooks.skyModel ? alignHooks.skyModel(img) : null;
  const line = skyLine(img, { r0, r1, sky });
  tm.line = performance.now();
  // what Align saw, for "Show what Align sees": the first step from the sky down, until a match picks among the candidates
  const show = (ln) => {
    alignHooks.seen = renderer.alignSeen = {
      at: performance.now(),
      pts: Array.from(ln.y, (yy, x) => (Number.isFinite(yy) ? { x: (x + 0.5) / k, y: yy / k, tree: !!ln.tree[x] } : null)),
    };
  };
  show(line);
  // the puzzle: the terrain's skyline slid over the line for every turn within reach
  let dYaw = 0, dPitch = 0, puzzle = null;
  let used = sets.find(st => st.id === lastSkyline) ?? sets[0];
  if (wide) {
    const obs = seenAngles(line, W, basis, focal, vw, vh);
    const profile = (st) => ({ id: st.id, bias: st.bias, at: (az) => sampleHorizon(st.h, az).angle });
    const opts = { yawRange: PUZZLE.yaw, pitchRange: PUZZLE.pitch };
    // the full skyline first; the nearer ones (haze hiding the far ridges) only when it does not fit clearly
    puzzle = puzzleMatch(obs, [profile(sets[0])], opts);
    if (sets.length > 1 && !(puzzle && puzzle.score >= 0.75 && puzzle.distinct <= 0.5)) puzzle = puzzleMatch(obs, sets.map(profile), opts);
    tm.puzzle = performance.now();
    if (!puzzle) return { ok: false, yawOk: false, reason: 'covered', line };
    if (puzzle.score < 0.35) return { ok: false, yawOk: false, reason: 'weak', puzzle, line };
    if (puzzle.distinct > 0.7) return { ok: false, yawOk: false, reason: 'ambiguous', puzzle, line };
    dYaw = puzzle.yawDeg;
    dPitch = puzzle.pitchDeg;
    used = sets.find(st => st.id === puzzle.profile) ?? sets[0];
  }
  // the precise fit: the drawn skyline drawn at the answer so far, fitted to the land of the line —
  // in each column the candidate that fits it (a ridge under a cloud's base, not the cloud)
  const b2 = dYaw || dPitch ? turnBasis(basis, dYaw, dPitch) : basis;
  const fine = wide ? clamp((puzzle.width ?? 0) / 2 + 1.5, 2.5, 8) : 4;
  const ext = Math.ceil((fine + 1) * ppd) + 4;
  const rows = drawnRows(projectSkylinePoints(used.h, b2, focal, vw, vh, fine + 1), vw, W, ext);
  const fit = fitToLine(line, predicted(rows.y, rows.w, ext), ppd, { maxShiftDeg: fine, featureless: wide && puzzle.shape < 0.2 });
  if (fit.matched) show(fit.matched);
  const matched = fit.matched;
  tm.fit = performance.now();
  const timing = { line: Math.round(tm.line - tm.start), puzzle: tm.puzzle ? Math.round(tm.puzzle - tm.line) : 0, fit: Math.round(tm.fit - (tm.puzzle ?? tm.line)) };
  // a turn of the drawn world one way is the compass out the other: true heading = seen + dYaw
  return { ...fit, yawDeg: (fit.yawDeg ?? 0) - dYaw, pitchDeg: (fit.pitchDeg ?? 0) + dPitch, puzzle, skyline: used.id, wide, line, matched, timing };
}

/** The edge search of before (±15°), as the last try when the line could not be fitted. */
function edgeSearch(img, basis, focal, vw, vh, ppd) {
  const ext = Math.ceil(WIDE.yaw * ppd) + 4;
  const pts = projectSkylinePoints(app.horizon, basis, focal, vw, vh, WIDE.yaw + 1);
  const { y, w } = drawnRows(pts, vw, img.width, ext);
  return { ...alignToSkyline(img, predicted(y, w, ext), ppd, { yawDeg: WIDE.yaw, pitchDeg: WIDE.pitch }), skyline: 'all', wide: true, edge: true };
}

/**
 * One picture, matched — wide (the puzzle, then the edge search of before
 * as the last try) or near where the view stands. Returns the result with
 * the manual corrections as they were when the picture was taken, or null.
 */
function measure(wide) {
  const vw = canvas.clientWidth, vh = canvas.clientHeight;
  const tf = performance.now();
  const img = alignHooks.frameSource ? alignHooks.frameSource() : captureFrame(camera.video, vw, vh, FRAME_W);
  if (!img) return null;
  const focal = focalPx();
  const ppd = focal * DEG * (img.width / vw);                 // px per degree at analysis scale
  const basis = app.tracker.getBasis();
  const base = { yaw0: app.tracker.manualYaw, pitch0: app.tracker.manualPitch, img, ppd, frameMs: Math.round(performance.now() - tf) };
  const t0 = performance.now();
  let r = seeAndFit(img, basis, focal, vw, vh, ppd, wide);
  if (wide && !r.yawOk) {
    const old = edgeSearch(img, basis, focal, vw, vh, ppd);
    if (old.yawOk || (old.ok && !r.ok)) r = { ...old, line: r.line, matched: r.matched, puzzle: r.puzzle };
  }
  return { ...r, ...base, ms: Math.round(performance.now() - t0) };
}

/** The view's heading now (for markers). */
const headingNow = () => app.lastResult?.heading ?? null;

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
  // locked and agreeing: look near; otherwise — or after three misses near — look wide (the puzzle)
  const near = yawF.locked && yawF.out.length === 0 && misses < 3;
  busy = true;
  let r = null;
  try { r = measure(!near); } catch (e) { console.warn('[SkylineAR] align by itself:', e); }
  busy = false;
  alignHooks.last = r && { ...r, y: undefined, conf: undefined, img: undefined, line: undefined, matched: undefined, at: now };
  if (!r) return;
  misses = r.yawOk ? 0 : near ? misses + 1 : misses;
  if (r.ok) pitchF.update(r.pitch0 + r.pitchDeg, pitchVar(r));
  const verdict = r.yawOk ? yawF.update(r.yaw0 + r.yawDeg, yawVar(r)) : 'skip';
  if (verdict === 'init' || verdict === 'accept' || verdict === 'reset') {
    lastLock = now;
    if (r.skyline) lastSkyline = r.skyline;
    // a known marker: on a new lock, and now and then while it keeps agreeing
    const t = app.tracker, newest = t.markers[t.markers.length - 1];
    if (verdict !== 'accept' || !newest || now - newest.at > MARKER_EVERY_MS) t.addMarker('auto', headingNow());
  }
  if (verdict === 'init' && !announced) {
    announced = true;
    const big = Math.abs(r.yaw0 + r.yawDeg) >= 8;
    ui.toast(big ? `Aligned to the skyline by itself — the compass was ${Math.round(Math.abs(r.yaw0 + r.yawDeg))}° off here. Held from now on.`
      : 'Aligned to the skyline by itself, and held there.', { ttl: 3500 });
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
    if (Math.abs(d) > 0.005) { t.manualYaw = clamp(t.manualYaw + d * k, -90, 90); moved = true; }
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
  lastAt = 0; lastSensor = null; steadySince = 0; lastLock = 0; misses = 0;
  setState(settings.autoAlign === false ? 'off' : 'searching');
}

/** The Align button: match now, look wide, apply at once if sure. */
export function alignNow() {
  if (!usable()) {
    ui.toast('Align needs the live camera view.', { ttl: 3500 });
    return;
  }
  const r = measure(true);
  if (!r) { ui.toast('Camera frame not ready — try again.', { ttl: 3000 }); return; }
  const t = app.tracker;
  if (r.yawOk) {
    t.manualYaw = clamp(r.yaw0 + r.yawDeg, -90, 90);
    t.manualPitch = clamp(r.pitch0 + r.pitchDeg, -10, 10);
    yawF.reset(t.manualYaw, yawVar(r));
    pitchF.reset(t.manualPitch, pitchVar(r));
    lastLock = performance.now();
    if (r.skyline) lastSkyline = r.skyline;
    t.addMarker('align', headingNow());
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
    edge: 'Could not settle on where the skyline fits — drag close by hand, then tap again.',
    covered: 'Trees, cloud or fog hide too much of the skyline — drag to align by hand.',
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
  const big = alignHooks.frameSource ? alignHooks.frameSource() : captureFrame(camera.video, vw, vh, FRAME_W * 2);
  const r = measure(true);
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
  const t = app.tracker;
  const doc = {
    kind: 'skylinear-align-frame', version: 2, at: new Date().toISOString(),
    position: app.pos, view: { width: vw, height: vh, vFovDeg: settings.vFovDeg, focal },
    pose: { heading: app.lastResult?.heading, pitch: app.lastResult?.pitch, alpha: t.alpha, beta: t.beta, gamma: t.gamma,
      alphaOffset: t.alphaOffset, manualYaw: t.manualYaw, manualPitch: t.manualPitch, declination: t.declination,
      held: t.held, markers: t.markers.map(m => ({ src: m.src, heading: m.heading, ageS: Math.round((performance.now() - m.at) / 1000) })),
      compassDisagreeDeg: t.compassDisagreement() },
    analysis: { width: FRAME_W, height: Math.round(FRAME_W * vh / vw), ppd: r.ppd, ext, drawn: round(rows.y), weight: round(rows.w) },
    // the line between sky and land Align found (rows at analysis size; 1 where taken for trees), the
    // candidates below its first steps (column x's j-th at x·k + j), and the line as the match took it
    seen: r.line ? { y: round(r.line.y), tree: Array.from(r.line.tree),
      cand: r.line.cand ? { k: r.line.cand.k, y: round(r.line.cand.y) } : null, matched: r.matched ? round(r.matched.y) : null } : null,
    match: { ok: r.ok, yawOk: r.yawOk, reason: r.reason, yawDeg: r.yawDeg, pitchDeg: r.pitchDeg, rollDeg: r.rollDeg,
      rmsDeg: r.rmsDeg, coverage: r.coverage, support: r.support, distinct: r.distinct, skyline: r.skyline, wide: r.wide,
      ms: r.ms, frameMs: r.frameMs, timing: r.timing ?? null,
      edgeSearch: !!r.edge, puzzle: r.puzzle ?? null, traced: r.y ? round(r.y) : null },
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
