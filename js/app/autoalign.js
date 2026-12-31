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
// in a row, it looks wide again. A first lock wants three clear fits in a
// row that agree.
//
// Put right by hand — a drag, or the Align button — the view is anchored
// there (anchorView): from then on Align by itself only follows the
// gyroscope's slow drift, with clear fits (most of the land on the skyline,
// closely) within a degree of where the hand put it (a little more as the
// minutes pass), and never starts again from fits that agree with each
// other somewhere else — a window bar, a cloud bank, a nearer ridge. If the
// camera keeps seeing the skyline clearly elsewhere, it says so once (tap ⌖
// to snap there). Reset, or the hold letting go, ends the anchor.
//
// How it looks (skyfinder.js): first the line between sky and land, found
// across the whole picture on its own — in each column the first step down
// from the sky, and the clear ones below it as candidates (a cloud's top or
// base can come first); then, while not locked, the terrain's skyline
// fitted to that line like a puzzle piece over ±45° of compass error (and
// the nearer skylines haze leaves, when the full one does not fit clearly),
// each column by whichever candidate fits; then a precise fit of turn, tilt
// and roll to the land of the line as matched. Every sure match is a known
// marker: the view is held to it, and turning follows the gyroscope rather
// than the compass (sensors.js).
//
// alignHooks.skyModel is where a small sky-detection network can plug in
// (ImageData → sky probability per pixel): the line is then read from it.
//
// The precise fit also measures the camera's own field of view (a zoom
// against the one drawn with, from the far ridges) and where you stand (a
// few metres east, north and up of where GPS put you, from the parallax of
// the hills close by). Each sure match adds what it says; once enough agree,
// the field of view — the lines' scale — is set (while Auto scale is on:
// app/lens.js; scaled by hand, it is left alone) and the view is worked out
// again from the corrected viewpoint — near hills then line up too.
//
// When the wide looks see the skyline but it fits nowhere within ±45° (the
// compass far out, or the scale), the drawn skyline is turned all the way
// round, at five scales from 15% narrower to 17% wider, one scale a look
// (CIRCLE); the best answer must beat every other turn at every scale
// clearly (skyfinder.js pickScaled), and is then checked by the usual look
// at that turn and scale before the view is turned there — and the lines
// scaled to it. The Align button does the same at once when nothing fits
// near, and turning Auto scale on measures the scale at once.
//
// Zoomed in (app/lens.js), a near look reads the part on screen (at the
// zoom's own detail: captureFrame's crop), a wide look and the search all
// the way round the whole picture the camera takes (more skyline to match).
// ---------------------------------------------------------------------------

import { APP_VERSION, saveSettings, settings } from '../config.js';
import { DEG, clamp, destPoint, haversine, headingFromBasis, pitchFromBasis } from '../geo.js';
import { compassWords } from '../details.js';
import { OrientationTracker } from '../sensors.js';
import { AlignFilter, captureFrame, drawnRows, lineRelief, seenAngles, turnBasis } from '../align.js';
import { choosePuzzle, fitToLine, pickScaled, predicted, puzzleMatch, skyLine } from '../skyfinder.js';
import { horizonAngleAt, sampleHorizon, skylineWithin } from '../horizon.js';
import { fitWithOutlines, outlineCurves } from '../outlines.js';
import { BODY, GLOW, bodyNow, findDisc, fromPicture, glowCue, skyFix, toPicture } from '../celestial.js';
import { projectSkylinePoints } from '../renderer.js';
import { $, app, camera, canvas, mapCovers, renderer, ui } from './state.js';
import { focalPx, invalidate } from './loop.js';
import { recomputeView } from './viewpoint.js';
import { lensHooks, syncLens } from './lens.js';
import { MASK_W, askMask, maskFor, maskState, onMask, startMask, stopMask, wantsPicture } from './skymask.js';
import { SEES, clearSees, noteSees, seesNow, seesText } from './sees.js';
import { forgetCorrection, recallCorrection, rememberCorrection } from './remember.js';

const FRAME_W = 320;            // the analysis picture's width
const PUZZLE = { yaw: 45, pitch: 4 };      // the wide search's reach
// When the puzzle's best does not stand out (its rival scores over `from` of it), the best and the other
// peaks are each fitted precisely and the one that fits to a pixel is taken (skyfinder.js choosePuzzle);
// still ambiguous if the next answer comes within maxDistinct of it.
const VERIFY = { from: 0.5, maxDistinct: 0.7, minRel: 0.5, max: 3 };
const HAZE_KM = [3, 6, 12];                // nearer skylines tried, for when haze hides the far ridges
const PAUSE_AFTER_DRAG_MS = 3000;
const SAVE_EXT_DEG = 15;                   // a saved frame's drawn skyline reaches this far beyond the picture
// Put right by hand (or by the Align button): the anchor. Only clear fits (most of the land on the skyline,
// closely) move the view from there, and only within reach of it — a degree, growing a quarter of a degree
// a minute for the gyroscope's own drift — and never by starting again from fits that agree elsewhere.
// Following the compass (no hold), the compass itself wobbles a little as the phone turns: the reach is then at least
// compassReachDeg, and the filter follows at Align's usual pace.
const ANCHOR = { yawVar: 0.2 ** 2, pitchVar: 0.15 ** 2, q: 0.002, qPitch: 0.001, reachDeg: 1, perMinDeg: 0.25, compassReachDeg: 4,
  pitchReachDeg: 0.8, pitchPerMinDeg: 0.15, minCoverage: 0.6, maxRmsDeg: 0.25, fine: 2.5,
  peekEveryMs: 4000 };       // now and then a wide look — only to tell whether the camera sees the skyline clearly elsewhere
// A first lock (nothing put right yet) wants three fits in a row that agree, each clear: a wide look's
// puzzle answer that stands out, most of the land on the skyline.
// (Coverage counts the whole drawn skyline: through a window its frame hides a quarter or more of it, and a
// clear fit there covers 0.45–0.6 — so 0.4, with the closer check of look-alike answers doing the rest.)
const FIRST = { minCoverage: 0.4, minScore: 0.45, maxDistinct: 0.65 };
// Held to its markers, the view only starts again elsewhere on fits this clear (a near look whose true answer
// lies beyond its reach can be sure of a wrong turn within it, the same one picture after picture).
const CLEAR = { minCoverage: 0.75, maxRmsDeg: 0.15, maxDistinct: 0.5 };
const MARKER_EVERY_MS = 20000;             // a lock that keeps agreeing adds a marker this often
// Held where it was put (by hand, the ⌖ button or a lock of its own), a near look's fit too partial to trust on
// its own — a window's frame and a forest hiding most of the skyline, overcast hiding a far shoulder — still
// keeps the view on it when it is steady: enough columns on the skyline closely, the turn pinned down and
// standing out within the look, no more roll than a phone leaves. Within reach of where the view is held
// only, and weighed less the less of the skyline it covers (so a few such fits move the view, not one).
const TRACK = { minInliers: 35, maxRmsDeg: 0.3, maxSigmaYawDeg: 0.35, maxDistinct: 0.8, maxRollDeg: 2.5 };
// The search all the way round, and over the scale: after three wide looks in a row see the skyline but fit
// it nowhere, at most this often; the drawn world at each scale (its width × s), one scale a look.
const CIRCLE = { scales: [1, 0.92, 1.08, 0.85, 1.17], afterMisses: 3, everyMs: 15000, minLand: 0.35, columns: 120, minReliefDeg: 1.5, sameDeg: 1.5, apartDeg: 15 };
// The sun and the moon (celestial.js): where they are looked for — across the whole picture at their height until
// Align holds the view, or while the hold has gone unconfirmed for sureMs (the compass, or a correction kept from a
// wrong match, may be out by any amount: one night by 115°), a little either way while it keeps being confirmed —
// within tiltDeg of their height. Found within nearDeg of where the view puts it, taken by itself; farther (a lamp or
// a reflection could be at its height), only with the skyline's agreement, or offered to tap. How long what they
// said counts; how long a "possible moon" stays offered, and after how long it is said in a toast too.
// Aligned to the sun or moon, the view is held on it while it is in the picture; not seen for holdMs (turned away,
// behind a cloud), the contour lines are trusted again (the gyroscope drifts), and it is used again once back.
// Followed — in the picture, and aligned to or moving the view within keepMs — it leads: it is looked for every
// trackMs, between the looks at the skyline, with the phone only roughly still (turning less than trackRate °/s; a
// sighting weighed less the faster the phone turns, the picture lagging the motion sensors by about lagS). At night
// (the sun darkSunEl under the horizon or more), a moon darkClearDeg or more over the terrain is taken without the
// camera's line or the sky model saying there is sky under it: in the dark neither sees the sky round the moon (one
// night the model took the sky just under the moon for land in 9 of 11 pictures, and Align saw the moon in 3).
const SKY = { lockedYawDeg: 1.5, unlockedTiltDeg: 2.5, lockedTiltDeg: 1.2, nearDeg: 30, sureMs: 10000, keepMs: 30000, glowKeepMs: 60000, glowAgainMs: 20000, askMs: 8000, tellMs: 4000, holdMs: 6000,
  trackMs: 250, trackRate: 20, lagS: 0.08, darkSunEl: -6, darkClearDeg: 5 };
// Following the phone's compass (Settings → Camera and compass → Follow the phone's compass, on by default): the
// view turns with the compass all the time, as the iPhone's Compass app does — nothing is held, nothing drifts, no
// correction from an earlier session is brought back. Align by itself then only fine-tunes it, within a band round
// it: as far as the phone says its compass may be off (iOS's own accuracy, webkitCompassAccuracy), at least minDeg,
// at most maxDeg — centred on the correction you last made yourself (a drag, ⌖, a tap on the moon; none after
// Reset). A clear fit or a sun or moon farther off is not taken by itself: it is offered (⌖, "possible moon found"),
// said at most every tellEveryMs. No search all the way round by itself (the ⌖ button still does one).
// A wide look searches the band; when it sees the skyline but fits it nowhere three times, one in peekEveryMs
// searches the whole ±45° — only to tell where it fits.
const BAND = { minDeg: 10, maxDeg: 30, tellEveryMs: 30000, peekEveryMs: 8000 };
// A fit's zoom counts only where the picture pins it down: far ridge enough across it, and the zoom not
// to be mistaken for a turn and a tilt (a smooth skyline at one height: skyfinder.js fitPoseFull zoomVif).
const zoomKnown = (r) => Number.isFinite(r?.z) && Number.isFinite(r.sigmaZoom) && r.sigmaZoom < 0.02 && r.farCols >= 60 && (r.zoomVif ?? Infinity) <= 100;

/** A heading difference within ±180°. */
const wrap180 = (a) => ((((a + 180) % 360) + 360) % 360) - 180;

/** Following the phone's compass (the default)? */
const leads = () => settings.compassLeads !== false;

const yawF = new AlignFilter({ q: 0.02, agree: 0.8, initCount: 3 });
const pitchF = new AlignFilter({ q: 0.01, agree: 0.6 });
let anchor = null;               // { yaw, pitch, at, src, disagree, told }: where the hand (or the Align button) put the view
let timer = 0, lastAt = 0, lastSensor = null, steadySince = 0, lastLock = 0, announced = false, busy = false;
let rateNow = 0;                 // how fast the phone turns now (°/s, steady())
let predictAt = 0;               // when the filters were last brought up to date (predictTo)
let lastSkyAt = 0;               // when the sun or moon followed was last looked for between the looks (tick)
let misses = 0;                  // pictures in a row the near look could not match: three, and it looks wide again
let wideMisses = 0;              // wide looks in a row that saw the skyline but fitted it nowhere: three, and it looks all the way round
let job = null, lastJobAt = -1e9;   // the search all the way round under way (one scale a look), and when the last began
let skySeen = null;              // the sun or moon seen lately, as a compass correction: { kind, zYaw, zPitch, varYaw, at, n, verdict }
let skyAsk = null;               // a sun or moon not taken by itself, offered to tap: { kind, at, since, told, items: [{ az, el, r, zYaw, zPitch }] }
let skyHeld = null;              // the view was aligned to this sun or moon ('sun' | 'moon'), held on it until it left the picture
const skyFoundAt = { sun: 0, moon: 0 };   // when each was last found in the picture
const skyTookAt = { sun: -1e9, moon: -1e9 };   // and when a sighting of it last moved the view
let skyAskToldAt = -1e9;          // when a "possible moon" was last said in a toast
let glowSeen = null, glowOff = 0;   // the glow seen plainly lately (its two corrections), and when it last disagreed with the hold
let recalled = false, keptAt = -1e9;  // the correction kept for where you stand: looked up once a session; last saved
let bandBase = 0;                // following the compass: the correction you last made yourself — the band's middle
let bandToldAt = -1e9;           // when a fit or a sun or moon outside the band was last told about
let fullAt = -1e9;               // when a wide look last searched the whole ±45° while following the compass
const outside = [];              // the latest clear fits outside the band (three alike: told about)

/**
 * Following the compass: the band Align by itself may move the view within — { center, half } in the terms the
 * view is corrected in (manualYaw) — or null when the compass does not lead (Align may take the view anywhere).
 */
function band() {
  if (!leads()) return null;
  const acc = app.tracker?.compassAccuracy;
  return { center: bandBase, half: clamp(Number.isFinite(acc) && acc > 0 ? acc : 0, BAND.minDeg, BAND.maxDeg) };
}
const inBand = (z, b = band()) => !b || Math.abs(wrap180(z - b.center)) <= b.half;
/** The filter takes nothing outside the band (AlignFilter limit). */
const syncBand = () => { yawF.limit = band(); };
/** How far either side of the view a wide look (the puzzle) searches: ±45° — following the compass, as far as the band reaches. */
function wideReach() {
  const b = band();
  if (!b) return PUZZLE.yaw;
  return clamp(b.half + Math.abs(wrap180((app.tracker?.manualYaw ?? 0) - b.center)) + 1, 6, PUZZLE.yaw);
}

/**
 * Tests may hand frames in instead of the camera (frameSource: () =>
 * ImageData). The sky model (Settings → Experimental; skymask.js) gives the
 * line between sky and land when it is on; a test may put its own in its
 * place (skyModel: (ImageData, { basis, focal, vw, vh }) → { sky, land, near }
 * — Float32Arrays of chances, one value a pixel — or a Float32Array of sky
 * chances alone, or null for the old way). `last` is the latest match; `seen` the
 * line found in it, in view pixels (what Settings → Experimental → Show what
 * Align sees draws); `learned` what the fits have set (field of view,
 * viewpoint); `learn(result)` adds a sure fit's zoom and place, as each
 * look does (for tests and diagnostics).
 */
export const alignHooks = { frameSource: null, skyModel: null, last: null, seen: null, learned: {} };
// (for the tests: what the view is held by — 'hand', 'align', 'sun', 'moon' — and the sun or moon let go of)
Object.defineProperty(alignHooks, 'held', { get: () => ({ by: anchor?.src ?? null, sky: skyHeld }) });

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
  queueMicrotask(showSees);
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
 * world to it — over ±45° when `wide` (the puzzle; following the compass, only
 * as far as the band round it reaches, unless wideDeg says), else `near` degrees round
 * where it is — and say how far it is off, in the terms the view is corrected
 * in (manualYaw += yawDeg, manualPitch += pitchDeg). focal: the picture's own
 * (the whole camera picture's, or the zoomed part's).
 */
function seeAndFit(img, basis, focal, vw, vh, ppd, wide, near = 4, wideDeg = null) {
  const W = img.width, k = W / vw;
  const heading = headingFromBasis(basis.f, basis.u), pitch = pitchFromBasis(basis.f);
  const halfFov = Math.atan((vw / 2) / focal) / DEG;
  const sets = skylines(app.horizon);
  // the rows the line can be in: the terrain's elevations within reach, with room for the tilt and for trees
  // (a wide look: over the band round the compass it follows, or `wideDeg` when given — the ⌖ button, a search's checks)
  const wDeg = wide ? (wideDeg ?? wideReach()) : 0;
  const reach = wide ? wDeg : near + 1;
  let elHi = -90, elLo = 90;
  for (let a = -halfFov - reach; a <= halfFov + reach; a += 0.5) {
    for (const st of sets) {
      const e = sampleHorizon(st.h, heading + a).angle;
      if (e > elHi) elHi = e;
      if (e < elLo) elLo = e;
    }
  }
  const rowOf = (el) => (vh / 2 - focal * Math.tan(clamp(el - pitch, -80, 80) * DEG)) * k;
  const rowOfRaw = (el) => rowOf(el + (app.tracker?.manualPitch ?? 0));     // the phone's own level, without Align's tilt
  const r0 = clamp(rowOf(elHi + 8), img.height * 0.03, img.height * 0.85);
  const r1 = clamp(rowOf(elLo - 6), r0 + 12, img.height * 0.97);
  const tm = { start: performance.now() };
  const model = modelFor(img, { basis, focal, vw, vh, r0, r1 });
  const line = skyLine(img, { r0, r1, model, ppd, farFrom: rowOfRaw(elHi + SEES.overDeg) });
  line.model = !!model;
  // over any terrain within reach by more than the phone's own sense of level leaves (SEES.overDeg, Align's tilt
  // taken off): a cloud's edge or something near, which under overcast the model can take for land — not matched
  if (model) dropOver(line, rowOfRaw(elHi + SEES.overDeg));
  tm.line = performance.now();
  // what Align saw, for "Show what Align sees": the first step from the sky down, until a match picks among
  // the candidates — in view pixels at the picture's own focal length (the renderer scales it to the zoom shown)
  const show = (ln) => {
    // with the bearing and height each point was seen at, so the renderer keeps it on the land as the phone moves
    const obs = seenAngles(ln, W, basis, focal, vw, vh);
    alignHooks.seen = renderer.alignSeen = {
      at: performance.now(), focal, model: !!model,
      pts: Array.from(ln.y, (yy, x) => (Number.isFinite(yy) ? { x: (x + 0.5) / k, y: yy / k, tree: !!ln.tree[x], az: obs.az[x], el: obs.el[x] } : null)),
    };
  };
  show(line);
  // the precise fit: the drawn skyline drawn turned by (dy, dp) on skyline set `st`, fitted to the land of the
  // line — in each column the candidate that fits it (a ridge under a cloud's base, not the cloud) — and with
  // it the zoom and, on GPS in the camera view, where you stand, within the fix's accuracy
  const onGps = app.mode === 'ar' && !app.devPos && !app.noGpsHold;
  const full = { cy: img.height / 2, sigmaZoom: 0.06,
    sigmaPosM: onGps ? clamp(app.gpsAccuracy ?? 10, 4, 30) : 0.01, sigmaUpM: onGps ? 5 : 0.01 };
  let puzzle = null;
  const preciseAt = (dy, dp, st, fine) => {
    const b2 = dy || dp ? turnBasis(basis, dy, dp) : basis;
    const ext = Math.ceil((fine + 1) * ppd) + 4;
    const rows = drawnRows(projectSkylinePoints(st.h, b2, focal, vw, vh, fine + 1), vw, W, ext);
    return fitToLine(line, predicted(rows.y, rows.w, ext, rows.geo), ppd, { maxShiftDeg: fine, featureless: wide && puzzle?.shape < 0.2, full });
  };
  // the puzzle: the terrain's skyline slid over the line for every turn within reach
  let dYaw = 0, dPitch = 0, verified = null, fit = null, wFine = 0;
  let used = sets.find(st => st.id === lastSkyline) ?? sets[0];
  const fine = wide ? null : near;
  if (wide) {
    const obs = seenAngles(line, W, basis, focal, vw, vh);
    const profile = (st) => ({ id: st.id, bias: st.bias, at: (az) => sampleHorizon(st.h, az).angle, dist: (az) => sampleHorizon(st.h, az).dist });
    const opts = { yawRange: wDeg, pitchRange: PUZZLE.pitch };
    // the full skyline first; the nearer ones (haze hiding the far ridges) only when it does not fit clearly
    puzzle = puzzleMatch(obs, [profile(sets[0])], opts);
    if (sets.length > 1 && !(puzzle && puzzle.score >= 0.75 && puzzle.distinct <= 0.5)) puzzle = puzzleMatch(obs, sets.map(profile), opts);
    tm.puzzle = performance.now();
    if (!puzzle) return { ok: false, yawOk: false, reason: 'covered', wide, line };
    if (puzzle.score < 0.35) return { ok: false, yawOk: false, reason: 'weak', puzzle, wide, line };
    const setOf = (id) => sets.find(st => st.id === id) ?? sets[0];
    wFine = clamp((puzzle.width ?? 0) / 2 + 1.5, 2.5, 8);
    if (puzzle.distinct > VERIFY.from && puzzle.peaks?.length) {
      // the best does not stand out: it and the other peaks, each fitted precisely — the one that fits to a pixel
      const ch = choosePuzzle(puzzle, (c) => preciseAt(c.yawDeg, c.pitchDeg, setOf(c.profile), wFine), VERIFY);
      verified = { distinct: ch.distinct, score: ch.cand.score, value: ch.value, tried: ch.tried };
      tm.verify = performance.now();
      if (ch.distinct > VERIFY.maxDistinct) return { ok: false, yawOk: false, reason: 'ambiguous', puzzle, verified, wide, line };
      dYaw = ch.cand.yawDeg; dPitch = ch.cand.pitchDeg; used = setOf(ch.cand.profile); fit = ch.fit;
    } else {
      if (puzzle.distinct > 0.7) return { ok: false, yawOk: false, reason: 'ambiguous', puzzle, wide, line };
      dYaw = puzzle.yawDeg; dPitch = puzzle.pitchDeg; used = setOf(puzzle.profile);
    }
    fit ??= preciseAt(dYaw, dPitch, used, wFine);
  } else {
    fit = preciseAt(0, 0, used, fine);
  }
  // the terrain's inner outlines — a nearer ridge in front of farther land — where the picture shows them too:
  // they sharpen a sure fit by their shapes, and are left out where they disagree with it (outlines.js)
  if (fit.ok && fit.yawOk && settings.outlines !== false) {
    const b2 = dYaw || dPitch ? turnBasis(basis, dYaw, dPitch) : basis;
    // how surely GPS places you (the fit goes by the skyline's near hills again, with the outlines): a few metres at best
    const sigmaPosM = Math.max(3, app.noGpsHold ? 15 : full.sigmaPosM);
    fit = withOutlines(fit, { img, model, basis, b2, focal, vw, vh, ppd, fineDeg: wide ? wFine : fine, maxDistM: used.h.maxDist,
      ridges: sets[0].h.ridges, sigmaPosM });
  }
  if (fit.matched) show(fit.matched);
  const matched = fit.matched;
  tm.fit = performance.now();
  const timing = { line: Math.round(tm.line - tm.start), puzzle: tm.puzzle ? Math.round(tm.puzzle - tm.line) : 0,
    verify: tm.verify ? Math.round(tm.verify - tm.puzzle) : 0, fit: Math.round(tm.fit - (tm.verify ?? tm.puzzle ?? tm.line)) };
  // a turn of the drawn world one way is the compass out the other: true heading = seen + dYaw
  // value: how well the answer scored at a glance times how closely it fits (to weigh answers looked at apart)
  const value = (wide ? verified?.score ?? puzzle.score : 1) * (fit.sharp ?? 0);
  return { ...fit, yawDeg: (fit.yawDeg ?? 0) - dYaw, pitchDeg: (fit.pitchDeg ?? 0) + dPitch, puzzle, verified, value, skyline: used.id, wide, line, matched, timing,
    skyMask: model };
}

/**
 * A sure fit refined with the terrain's inner outlines (outlines.js), where the picture shows enough of them:
 * the fit with its turn, tilt and roll from the skyline and the outlines together, and `outlines` (how many
 * columns on them, how far they moved the turn); as it was, with `outlines` saying none counted, otherwise.
 * Where you stand, as the outlines' fit moves it, only serves the turn: the skyline's own (E, N, U) is kept for
 * learning where GPS puts you. The outlines' edges go to "Show what Align sees" (kept with their bearings).
 */
function withOutlines(fit, { img, model, basis, b2, focal, vw, vh, ppd, fineDeg, maxDistM, ridges, sigmaPosM }) {
  if (!ridges?.length) return fit;
  const W = img.width, k = W / vw;
  const ext = Math.ceil((fineDeg + 1.5) * ppd) + 4;
  const curves = outlineCurves(ridges, b2, focal, vw, vh, W, ext, { maxDistM: maxDistM ?? Infinity });
  if (!curves.length) return fit;
  const ref = fitWithOutlines(fit, curves, img, ppd, { model, sigmaPosM });
  if (!ref) return { ...fit, outlines: { on: 0, curves: 0, of: curves.length } };
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const { f, u, r } = basis;
  alignHooks.outlines = renderer.alignOutlines = { at: performance.now(), pts: ref.points.map(({ x, y, c }) => {
    const X = (x + 0.5) / k - vw / 2, Y = vh / 2 - y / k;
    const dx = f.x * focal + r.x * X + u.x * Y, dy = f.y * focal + r.y * X + u.y * Y, dz = f.z * focal + r.z * X + u.z * Y;
    return { x, c, az: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360, el: (Math.asin(dz / Math.hypot(dx, dy, dz)) * 180) / Math.PI };
  }) };
  return { ...fit, yawDeg: ref.yawDeg, pitchDeg: ref.pitchDeg, rollDeg: ref.rollDeg,
    outlines: { on: ref.on, tried: ref.tried, curves: ref.curves, of: curves.length, movedDeg: r3(ref.movedDeg), turnDeg: r3(ref.yawDeg - fit.yawDeg) } };
}

/** Leave out of a line the points above row `rCut` (a cloud's edge over any terrain): they and their candidates. */
function dropOver(line, rCut) {
  if (!Number.isFinite(rCut)) return;
  const K = line.cand?.k ?? 0;
  for (let x = 0; x < line.y.length; x++) {
    if (Number.isFinite(line.y[x]) && line.y[x] < rCut) { line.y[x] = NaN; line.tree[x] = 0; }
    for (let j = 0; j < K; j++) if (line.cand.y[x * K + j] < rCut) line.cand.y[x * K + j] = NaN;
  }
}

/**
 * What the sky model says of a picture, laid onto it (ctx: { basis, focal,
 * vw, vh, r0, r1 }): { sky, land, near }, or null — the model off, or no
 * fresh answer. A test's own model (alignHooks.skyModel) goes first.
 */
function modelFor(img, ctx) {
  const m = alignHooks.skyModel ? alignHooks.skyModel(img, ctx) : settings.aiSky ? maskFor(img, ctx) : null;
  return m instanceof Float32Array ? { sky: m, land: null, near: null } : m;
}

/**
 * The picture to read, and its focal length: the whole picture the camera
 * takes (`zoomed`: only the part on screen, blown up by the zoom).
 */
function grab(zoomed, W = FRAME_W) {
  const vw = canvas.clientWidth, vh = canvas.clientHeight, zoom = app.zoom || 1, z = zoomed ? zoom : 1;
  const img = alignHooks.frameSource ? alignHooks.frameSource({ zoom: z, width: W }) : captureFrame(camera.video, vw, vh, W, z);
  return img && { img, vw, vh, z, focal: focalPx() / zoom * z };
}

/**
 * One picture, matched — wide (the puzzle over ±45°) or near where the view
 * stands (`near` degrees either way). Always the whole camera picture, at any
 * zoom: the zoom is the same video blown up — no more detail, only softer
 * (at 4× a blur in which window bars, a lamp and reflections out-step the
 * ridge, and the line zigzags) — and the whole picture holds more skyline.
 * Returns the result with the manual corrections as they were when the
 * picture was taken, or null.
 */
function measure(wide, { near = 4, reach = null } = {}) {
  const tf = performance.now();
  const g = grab(false);
  if (!g) return null;
  const { img, vw, vh, focal } = g;
  const ppd = focal * DEG * (img.width / vw);                 // px per degree at analysis scale
  const basis = app.tracker.getBasis({ smooth: false });     // as the picture is now, not as the drawing catches up
  const base = { yaw0: app.tracker.manualYaw, pitch0: app.tracker.manualPitch, img, ppd, frameMs: Math.round(performance.now() - tf),
    fov0: settings.vFovDeg, zoom: g.z, pos0: app.pos ? { ...app.pos } : null, eye0: app.eyeNudge ?? 0,
    onGps: app.mode === 'ar' && !app.devPos && !app.noGpsHold, basis, focal, vw, vh };
  const t0 = performance.now();
  const r = seeAndFit(img, basis, focal, vw, vh, ppd, wide, near, reach);
  // the sun and the moon in the same picture (and the glow): one more measure of the compass, beside the skyline's
  let sky = null;
  try { sky = lookAtSky(img, basis, focal, vw, vh, ppd, r.line, r.skyMask); } catch (e) { console.warn('[SkylineAR] align: the sun and the moon', e); }
  return { ...r, ...base, sky, ms: Math.round(performance.now() - t0) };
}

/**
 * The sun and the moon in a picture (celestial.js): each looked for where it should be — if it stands clear of
 * the terrain there — up to a quarter turn from where the view puts it until Align holds the view, a little either
 * way while the hold keeps being confirmed — and within the phone's sense of level; the surer one seen is the picture's fix: { turnDeg (the view turned this
 * far clockwise puts it where it truly is), tiltDeg, sigmaDeg, … }. With the sun low and not seen itself, the
 * glow, if it says plainly where the sun's line runs. Returns { bodies, fix, glow } (null without a place, or
 * switched off in Settings).
 */
function lookAtSky(img, basis, focal, vw, vh, ppd, line, mask) {
  if (!app.pos || settings.sunMoon === false) return null;
  const now = skyNow(), W = img.width, out = { bodies: [], fix: null, glow: null };
  alignHooks.skyLooks = (alignHooks.skyLooks ?? 0) + 1;      // (how often the sky is looked at: for the tests)
  // (put by hand, the view is yours, not Align's: the sky is looked for everywhere, to offer what disagrees)
  const sure = yawF.locked && anchor?.src !== 'hand' && performance.now() - lastLock < SKY.sureMs;
  // (following the compass, the view moves with the compass's own wander between looks: a few degrees either way)
  const yawWin = Math.max(SKY.lockedYawDeg, 4 * yawF.sigma + 1, leads() ? ANCHOR.compassReachDeg + 1 : 0);
  const tiltWin = sure && pitchF.locked ? SKY.lockedTiltDeg : SKY.unlockedTiltDeg;
  for (const kind of ['sun', 'moon']) {
    const body = bodyNow(kind, now, app.pos.lat, app.pos.lon);
    const terrain = app.horizon ? horizonAngleAt(app.horizon, body.az) : 0;
    const rec = { kind, az: body.az, el: body.el, clearDeg: body.el - terrain };
    out.bodies.push(rec);
    if (rec.clearDeg < BODY[kind].clearDeg) { rec.why = 'hidden'; continue; }
    // where it should be in the picture; not held (or not lately confirmed), anywhere across it at its height — a
    // band wide enough for a phone held at a slant, each blob's own height then checked
    let pred = toPicture(basis, focal, vw, vh, W, body.az, body.el), winX = yawWin * ppd, winY = (tiltWin + 1) * ppd;
    if (!sure) {
      const mid = toPicture(basis, focal, vw, vh, W, headingFromBasis(basis.f, basis.u), body.el);
      pred = mid ? { x: W / 2, y: mid.y } : null;
      winX = W; winY = (tiltWin + 8) * ppd;
    }
    if (!pred) { rec.why = 'behind'; continue; }
    rec.pred = { x: Math.round(pred.x * 10) / 10, y: Math.round(pred.y * 10) / 10 };
    const atHeight = (x, y) => Math.abs(fromPicture(basis, focal, vw, vh, W, x, y).el - body.el) <= tiltWin;
    // at night, a moon well over the terrain: neither the camera's line nor the sky model can say it is on land
    const free = kind === 'moon' && out.bodies[0].el <= SKY.darkSunEl && rec.clearDeg >= SKY.darkClearDeg;
    const det = findDisc(img, { kind, pred, winX, winY, ppd, line: free ? null : line, mask: free ? null : mask, accept: atHeight });
    rec.why = det.found ? null : det.why;
    // two alike at its height (the moon and a lamp): which one is for you to say
    if (det.why === 'ambiguous') {
      rec.alts = det.alts.map(a => ({ x: a.x, y: a.y, dDeg: a.dDeg, ...skyFix(body, a.x, a.y, { basis, focal, vw, vh, W, dDeg: a.dDeg }) }));
    }
    if (!det.found) continue;
    const fix = skyFix(body, det.x, det.y, { basis, focal, vw, vh, W, dDeg: det.dDeg });
    Object.assign(rec, { x: det.x, y: det.y, dDeg: det.dDeg, ...fix });
    if (!out.fix || fix.sigmaDeg < out.fix.sigmaDeg) out.fix = rec;
  }
  const sun = out.bodies[0];
  if (!out.fix && sun.el >= GLOW.fromEl && sun.el <= GLOW.toEl && line?.y) {
    const azOf = (x) => fromPicture(basis, focal, vw, vh, W, x + 0.5, Number.isFinite(line.y[x]) ? line.y[x] : img.height / 2).az;
    const cue = glowCue(img, line, ppd, azOf, sun.az, { mask });
    if (cue) out.glow = { headings: cue.headings, r2: cue.r2, contrast: cue.contrast, heading: headingFromBasis(basis.f, basis.u), sunAz: sun.az };
  }
  // seen, for "Show what Align sees": where the camera saw it, kept with its bearing as the phone moves
  if (out.fix) alignHooks.skySeen = renderer.alignSky = { at: performance.now(), kind: out.fix.kind, az: out.fix.seenAz, el: out.fix.seenEl, r: out.fix.dDeg / 2 };
  alignHooks.sky = out;
  return out;
}

/** The moment the sun and the moon are worked out for: now (tests may set another, alignHooks.now). */
const skyNow = () => (alignHooks.now ? alignHooks.now() : new Date());

/** The sun and the moon alone, in a picture with no mountains to match (at night, or a sky the model sees no ridge in). */
function measureSky() {
  const g = grab(false);
  if (!g) return null;
  const { img, vw, vh, focal } = g;
  const ppd = focal * DEG * (img.width / vw), basis = app.tracker.getBasis({ smooth: false });
  const mask = modelFor(img, { basis, focal, vw, vh, r0: 0, r1: img.height - 1 });
  const sky = lookAtSky(img, basis, focal, vw, vh, ppd, null, mask);
  return { ok: false, yawOk: false, reason: 'sky-only', yaw0: app.tracker.manualYaw, pitch0: app.tracker.manualPitch, img, ppd, basis, focal, vw, vh, sky };
}

/** The view's heading now (for markers). */
const headingNow = () => app.lastResult?.heading ?? null;

// ---- what the precise fits say about the field of view and where you stand ----
// Kept as absolute values (the field of view each fit implies; the place and eye height it puts you at),
// so a pinch, or the view worked out again from a corrected place, leaves them all comparable.
const fovSeen = [];             // { fov, w }
const placeSeen = [];           // { lat, lon, eye, wH, wU }
let fovTold = false, placeTold = false;

const wmean = (list, key, wkey) => { let a = 0, b = 0; for (const o of list) { a += o[key] * o[wkey]; b += o[wkey]; } return a / b; };
const spread = (vals, m) => Math.sqrt(vals.reduce((a, v) => a + (v - m) ** 2, 0) / Math.max(1, vals.length - 1));

/** A sure fit's zoom and place, added to what is known; applied once enough agree. */
function learnFrom(r) {
  if (!r.yawOk || r.z == null || !(r.coverage >= 0.5)) return;
  // the field of view: from views with far ridge enough across them to tell a zoom (and that tell it from a turn and a tilt)
  if (zoomKnown(r)) {
    const fov = 2 * Math.atan(Math.tan((r.fov0 / 2) * DEG) / r.z) / DEG;
    fovSeen.push({ fov, w: 1 / Math.max(r.sigmaZoom, 0.003) ** 2 });
    if (fovSeen.length > 16) fovSeen.shift();
    settleFov();
  }
  // where you stand: from views with near hills in them, on GPS in the camera view
  if (r.onGps && r.nearCols >= 30 && r.sigmaPosM < 4 && r.pos0) {
    const dH = Math.hypot(r.E, r.N);
    const to = dH > 0.05 ? destPoint(r.pos0.lat, r.pos0.lon, dH, (Math.atan2(r.E, r.N) / DEG + 360) % 360) : r.pos0;
    if (placeSeen.length && haversine(placeSeen[0].lat, placeSeen[0].lon, to.lat, to.lon) > 60) placeSeen.length = 0;  // moved on
    placeSeen.push({ lat: to.lat, lon: to.lon, eye: (r.eye0 ?? 0) + r.U, wH: 1 / Math.max(r.sigmaPosM, 0.5) ** 2, wU: 1 / Math.max(r.sigmaUpM, 0.3) ** 2 });
    if (placeSeen.length > 12) placeSeen.shift();
    settlePlace();
  }
}

alignHooks.learn = (r) => learnFrom(r);
alignHooks.newSession = () => { recalled = false; };   // (tests: as if the app had just been opened here)

/** Set the lines' scale (the field of view at 1×) as measured; says from what to what. */
function setFov(fov, why) {
  const old = settings.vFovDeg;
  settings.vFovDeg = Math.round(clamp(fov, 30, 95) * 10) / 10;
  settings.fovCalibrated = true;                     // the lens's own estimate no longer overrides it
  settings.fovFrom = 'skyline';
  saveSettings();
  ui.syncFov?.();
  syncLens();
  invalidate();
  fovSeen.length = 0;
  alignHooks.learned.fov = { from: old, to: settings.vFovDeg, why, at: new Date().toISOString() };
  return { from: old, to: settings.vFovDeg };
}

/**
 * Four or more views that agree closely on a field of view a degree (or
 * 1.5%) or more from the one in use — or eight on half a degree (0.6%), once
 * it is close: take it — while Auto scale is on. Scaled by hand, the hand's
 * choice stays (the views are still kept, for when Auto is turned on again).
 */
function settleFov() {
  if (fovSeen.length < 4 || settings.autoScale === false) return;
  const fov = wmean(fovSeen, 'fov', 'w'), sd = spread(fovSeen.map(o => o.fov), fov);
  const old = settings.vFovDeg, n = fovSeen.length;
  const enough = n >= 8 ? Math.max(0.5, 0.006 * old) : Math.max(1, 0.015 * old);
  if (sd > 2 || sd / Math.sqrt(n) > 0.4 || Math.abs(fov - old) < enough) return;
  setFov(fov, 'fits');
  if (!fovTold) {
    fovTold = true;
    ui.toast(`Lines scaled to the skyline: field of view ${settings.vFovDeg}° (it was ${old}°).`, { ttl: 4500 });
  }
}

/** Six or more views that agree on where you stand, 3 m or more (or 2 m higher or lower) from where the view is drawn from: move it there. */
function settlePlace() {
  if (placeSeen.length < 6 || !app.pos) return;
  const ref = app.pos, kLat = 111320, kLon = 111320 * Math.cos(ref.lat * DEG);
  const xs = placeSeen.map(o => (o.lon - ref.lon) * kLon), ys = placeSeen.map(o => (o.lat - ref.lat) * kLat), es = placeSeen.map(o => o.eye);
  const wH = placeSeen.map(o => o.wH), wU = placeSeen.map(o => o.wU);
  const avg = (v, w) => v.reduce((a, x, i) => a + x * w[i], 0) / w.reduce((a, x) => a + x, 0);
  const E = avg(xs, wH), N = avg(ys, wH), eye = avg(es, wU), n = placeSeen.length;
  const sdH = Math.hypot(spread(xs, E), spread(ys, N)), sdU = spread(es, eye);
  if (sdH / Math.sqrt(n) > 2 || sdU / Math.sqrt(n) > 1.5) return;              // they do not agree yet
  const eyeNow = app.eyeNudge ?? 0;
  if (Math.hypot(E, N) < 3 && Math.abs(eye - eyeNow) < 2) return;               // close enough already
  const fix = app.gpsFix ?? app.pos;
  const to = destPoint(ref.lat, ref.lon, Math.hypot(E, N), (Math.atan2(E, N) / DEG + 360) % 360);
  const fromFix = haversine(fix.lat, fix.lon, to.lat, to.lon);
  if (fromFix > Math.max(15, 2.5 * (app.gpsAccuracy ?? 10)) || eye < -1.5 || eye > 25) return;   // more than GPS or a house would allow
  alignHooks.learned.place = { fromFixM: Math.round(fromFix * 10) / 10, eyeM: Math.round(eye * 10) / 10, at: new Date().toISOString() };
  recomputeView({ lat: to.lat, lon: to.lon, eye, why: 'nudge' });
  if (!placeTold) {
    placeTold = true;
    const brg = (Math.atan2((to.lon - fix.lon) * kLon, (to.lat - fix.lat) * kLat) / DEG + 360) % 360;
    const where = fromFix >= 1.5 ? `${Math.round(fromFix)} m ${compassWords(brg)} of the GPS fix` : 'where GPS put you';
    const up = Math.abs(eye) >= 1 ? `, eyes ${Math.round(eye + 2)} m above the ground` : '';
    ui.toast(`The hills close by fit best seen from ${where}${up} — drawn from there now.`, { ttl: 5500 });
  }
}

/** Forget what the fits taught about where you stand (and, if asked, go back to the GPS fix). */
export function forgetPlace({ back = false } = {}) {
  placeSeen.length = 0;
  const fix = app.gpsFix;
  if (back && fix && app.pos && app.mode === 'ar' && !app.devPos && !app.noGpsHold &&
      (haversine(fix.lat, fix.lon, app.pos.lat, app.pos.lon) > 1 || (app.eyeNudge ?? 0) !== 0)) {
    recomputeView({ lat: fix.lat, lon: fix.lon, eye: 0, why: 'nudge' });
  }
}

const yawVar = (r) => Math.max(0.15, r.sigmaYawDeg, 0.7 * r.rmsDeg) ** 2;
const pitchVar = (r) => Math.max(0.12, r.sigmaPitchDeg, 0.7 * r.rmsDeg) ** 2;

// ---- put right by hand: the anchor ----

/**
 * The view was just put on the real skyline — by a drag ('hand') or the
 * Align button ('align'): keep it there. From now Align by itself only
 * follows the gyroscope's slow drift: clear fits within reach of this
 * (ANCHOR), never a jump to a fit that agrees with itself somewhere else
 * (a window bar, a cloud bank, a nearer ridge). Reset lets go.
 */
export function anchorView(src = 'hand') {
  const t = app.tracker;
  if (!(t instanceof OrientationTracker)) return;
  anchor = { yaw: t.manualYaw, pitch: t.manualPitch, at: performance.now(), src, disagree: [], told: false };
  skyHeld = null;
  bandBase = t.manualYaw;                       // following the compass: Align fine-tunes round what you set
  outside.length = 0;
  syncBand();
  anchorFilters();
  job = null; wideMisses = 0; misses = 0;
  keepCorrection(t.manualYaw, src, true);
}

/** Where you stand by GPS (not at a map marker), for the kept correction: { lat, lon, accuracy } or null. */
const here = () => (app.gpsFix && !app.devPos ? { lat: app.gpsFix.lat, lon: app.gpsFix.lon, accuracy: app.gpsAccuracy ?? 0 } : null);

/** Keep the correction for where you stand (remember.js): at once when the view was put right, else at most every 20 s. */
function keepCorrection(yaw, src, now = false) {
  const h = here(), t = performance.now();
  if (!h || (!now && t - keptAt < 20000)) return;
  if (rememberCorrection({ ...h, yaw, src })) keptAt = t;
}

/**
 * Once a session, with the camera view up and nothing set yet: start from
 * the correction kept for where you stand (the compass is often out by the
 * same much in one place, indoors above all). Align fine-tunes it from there.
 * Not while following the compass (the default): then the view starts from
 * the compass as it is.
 */
function recallHere() {
  const t = app.tracker, h = here();
  if (recalled || !h || anchor || yawF.locked || Math.abs(t.manualYaw) > 0.01) return;
  recalled = true;
  if (leads()) return;                         // following the compass: it starts from the compass, as the Compass app does
  const e = recallCorrection(h.lat, h.lon, { accuracy: h.accuracy });
  if (!e) return;
  t.manualYaw = e.yaw;
  keepYawRound();
  ui.setCalReadout(t.manualYaw);
  invalidate();
  const days = Math.floor((Date.now() - e.at) / 864e5);
  const ago = days < 1 ? 'earlier today' : days < 2 ? 'yesterday' : `${days} days ago`;
  ui.toast(`Started from your compass correction here last time (${Math.round(Math.abs(e.yaw))}°, ${ago}). Reset forgets it.`, { ttl: 4500 });
}

/** Reset: forget the correction kept here, and do not bring it back this session. */
export function forgetHere() {
  recalled = true;
  const h = here();
  if (h) forgetCorrection(h.lat, h.lon, { accuracy: h.accuracy });
}

function anchorFilters() {
  yawF.reset(anchor.yaw, ANCHOR.yawVar);
  pitchF.reset(anchor.pitch, ANCHOR.pitchVar);
  yawF.q = ANCHOR.q; pitchF.q = ANCHOR.qPitch;
  yawF.allowReset = false; pitchF.allowReset = false;
  // following the compass: it may follow the compass's own wobble within reach (anchoredUpdate feeds nothing farther)
  if (leads()) { yawF.q = 0.02; yawF.allowReset = true; }
}

function dropAnchor() {
  anchor = null;
  yawF.q = 0.02; pitchF.q = 0.01;
  yawF.allowReset = true; pitchF.allowReset = true;
}

/** How far from the anchor a fit may still move the view, now: a degree, and more as the gyroscope drifts. */
const anchorReach = (now, base, perMin) => base + perMin * Math.max(0, now - anchor.at) / 60000;
/** The turn's reach: following the compass, at least ANCHOR.compassReachDeg (nothing drifts, but the compass wobbles). */
const yawReach = (now) => Math.max(anchorReach(now, ANCHOR.reachDeg, ANCHOR.perMinDeg), leads() ? ANCHOR.compassReachDeg : 0);

/**
 * A fit while anchored: taken only if clear and within reach (the estimate
 * stays within reach too). Clear fits that keep agreeing elsewhere are told
 * about once — tap ⌖ to snap there — never taken by themselves.
 */
function anchoredUpdate(r, zYaw, now) {
  const clear = r.yawOk && r.coverage >= ANCHOR.minCoverage && r.rmsDeg <= ANCHOR.maxRmsDeg && (r.distinct ?? 0) <= 0.7;
  if (!clear && !tracks(r)) return 'skip';
  const reach = yawReach(now);
  const off = wrap180(zYaw - anchor.yaw);
  if (Math.abs(off) > reach) { if (clear) noteDisagreement(off, r); return 'reject'; }
  if (clear) anchor.disagree.length = 0;
  const verdict = yawF.update(anchor.yaw + off, clear ? yawVar(r) : trackVar(r));
  if (yawF.x != null) yawF.x = anchor.yaw + clamp(yawF.x - anchor.yaw, -reach, reach);
  // the tilt, likewise
  const pReach = anchorReach(now, ANCHOR.pitchReachDeg, ANCHOR.pitchPerMinDeg);
  const zp = r.pitch0 + r.pitchDeg;
  if (Math.abs(zp - anchor.pitch) <= pReach) pitchF.update(zp, pitchVar(r) * (clear ? 1 : thin(r)));
  if (pitchF.x != null) pitchF.x = anchor.pitch + clamp(pitchF.x - anchor.pitch, -pReach, pReach);
  return verdict;
}

/**
 * Following the compass: a clear fit that would take the view outside the band round it is not taken. Three in a
 * row that agree, and it says so — at most every half minute: tap ⌖ to align there, or drag.
 */
function noteOutside(z, r) {
  if (!clearFit(r) || (r.wide && !(lookScore(r) >= 0.6 && lookDistinct(r) <= 0.5))) return;
  outside.push(z);
  if (outside.length > 3) outside.shift();
  const now = performance.now(), b = band();
  if (!b || outside.length < 3 || Math.max(...outside) - Math.min(...outside) > 0.8 || now - bandToldAt < BAND.tellEveryMs) return;
  bandToldAt = now;
  const mean = outside.reduce((a, c) => a + c, 0) / outside.length, deg = Math.abs(wrap180(mean - b.center));
  ui.toast(`Align sees the skyline ${Math.round(deg)}° from where ${Math.abs(b.center) < 0.05 ? 'the compass points' : 'you put the view'} — more than it moves by itself (±${Math.round(b.half)}°). If the names are off, tap ⌖ to align there.`, { ttl: 7000 });
}

function noteDisagreement(off, r) {
  if (anchor.told || !clearFit(r) || (r.wide && !(lookScore(r) >= 0.6 && lookDistinct(r) <= 0.5))) return;
  const d = anchor.disagree;
  d.push(off);
  if (d.length > 3) d.shift();
  if (d.length < 3 || Math.max(...d) - Math.min(...d) > 0.5) return;
  anchor.told = true;
  const deg = Math.abs(d.reduce((a, b) => a + b, 0) / d.length);
  ui.toast(`The camera sees the skyline ${deg.toFixed(1)}° from where the lines are put — tap ⌖ to snap them there.`, { ttl: 6000 });
}

/** A near look's fit steady enough to keep a held view on it, though too partial to be sure of on its own. */
const tracks = (r) => !r.wide && Number.isFinite(r.yawDeg) && r.inliers >= TRACK.minInliers && r.rmsDeg <= TRACK.maxRmsDeg &&
  r.sigmaYawDeg <= TRACK.maxSigmaYawDeg && (r.distinct ?? 1) <= TRACK.maxDistinct && Math.abs(r.rollDeg ?? 0) <= TRACK.maxRollDeg &&
  r.reason !== 'featureless' && r.reason !== 'no-skyline';

/** Such a fit's variance: the usual, grown as the share of the skyline it covers falls below a clear fit's. */
const thin = (r) => Math.max(1, (ANCHOR.minCoverage / Math.max(r.coverage ?? 0, 0.15)) ** 2);
const trackVar = (r) => yawVar(r) * thin(r);

/** A fit clear enough to count towards starting again elsewhere while the view is held. */
const clearFit = (r) => r.coverage >= CLEAR.minCoverage && r.rmsDeg <= CLEAR.maxRmsDeg && (r.distinct ?? 1) <= CLEAR.maxDistinct;

/** A wide look's answer: how well it scored, and how far it stood out — checked closely where it was (verified). */
const lookScore = (r) => r.verified?.score ?? r.puzzle?.score ?? 0;
const lookDistinct = (r) => r.verified?.distinct ?? r.puzzle?.distinct ?? 1;

/** A first lock wants a clear fit: most of the land on the skyline, and (a wide look) a puzzle answer that stands out. */
const firstLockOk = (r) => r.coverage >= FIRST.minCoverage &&
  (!r.wide || (!!r.puzzle && lookScore(r) >= FIRST.minScore && lookDistinct(r) <= FIRST.maxDistinct));

// ---- the search all the way round, and over the scale ----

/** Enough of the line between sky and land found to search with (land, not trees, in a share of the columns)? */
function lineUsable(line) {
  if (!line?.y) return false;
  let land = 0;
  for (let x = 0; x < line.y.length; x++) if (Number.isFinite(line.y[x]) && !line.tree[x]) land++;
  return land >= CIRCLE.minLand * line.y.length;
}

/**
 * A wide look that fitted only flatly or loosely ('featureless'): of a skyline flat in the camera too — a
 * sea's horizon, a far low coast — it tells the tilt, not the turn (flatFit); of one whose camera line rises
 * and falls (CIRCLE.minReliefDeg or more) it matched the wrong stretch of terrain, so it tells neither, and
 * nothing within reach fits — a miss (shapedMiss). A near look stays where the view is put: its tilt counts.
 */
const shapedMiss = (r) => !!r?.wide && r.reason === 'featureless' && lineRelief(r.line, r.ppd) >= CIRCLE.minReliefDeg;
const flatFit = (r) => !!r?.ok && r.reason === 'featureless' && !shapedMiss(r);


/**
 * Begin a search over ±yawRange degrees (180: all the way round) and, while
 * the lines scale by themselves, over the scale too: one picture, its line
 * found once; then the puzzle at each scale (stepJob, one a look); then the
 * best of them checked by the usual look at that turn and scale (finishJob).
 */
function startJob({ yawRange = 180, why = 'auto' } = {}) {
  const g = grab(false);                        // the whole camera picture, whatever the zoom
  if (!g) return null;
  const { img, vw, vh, focal } = g;
  const t = app.tracker, basis = t.getBasis({ smooth: false });
  const heading = headingFromBasis(basis.f, basis.u), pitch = pitchFromBasis(basis.f);
  const halfFov = Math.atan((vw / 2) / focal) / DEG;
  // the rows the line can be in: every elevation the skyline reaches within reach (all round), with room for the scale
  let elHi = -90, elLo = 90;
  const span = Math.min(180, yawRange + 1.3 * halfFov);
  for (let a = -span; a <= span; a += 0.5) {
    const e = sampleHorizon(app.horizon, heading + a).angle;
    if (e > elHi) elHi = e;
    if (e < elLo) elLo = e;
  }
  const k = img.width / vw;
  const rowOf = (el) => (vh / 2 - focal * Math.tan(clamp(el - pitch, -80, 80) * DEG)) * k;
  const r0 = clamp(rowOf(pitch + 1.2 * (elHi - pitch) + 9), img.height * 0.03, img.height * 0.85);
  const r1 = clamp(rowOf(pitch + 1.2 * (elLo - pitch) - 7), r0 + 12, img.height * 0.97);
  const model = modelFor(img, { basis, focal, vw, vh, r0, r1 });
  // a cloud's edge over any terrain all round (with room for the scale): not searched with
  const raw = pitch - (t.manualPitch ?? 0), rCut = rowOf(raw + 1.2 * (elHi + SEES.overDeg - raw) + (t.manualPitch ?? 0));
  const line = skyLine(img, { r0, r1, model, ppd: focal * DEG * k, farFrom: rCut });
  if (model) dropOver(line, rCut);
  return {
    img, line, basis, focal, vw, vh, halfFov, yawRange, why,
    yaw0: t.manualYaw, pitch0: t.manualPitch, fov0: settings.vFovDeg, zoom: g.z,
    pos0: app.pos ? { ...app.pos } : null, eye0: app.eyeNudge ?? 0, onGps: app.mode === 'ar' && !app.devPos && !app.noGpsHold,
    touched: app.alignTouchedAt ?? null,
    scales: settings.autoScale !== false ? CIRCLE.scales : [1],
    i: 0, res: [], usable: lineUsable(line), at: performance.now(),
  };
}

/** The puzzle at the search's next scale: the drawn world j.scales[i] times as wide. */
function stepJob(j) {
  const s = j.scales[j.i++];
  const obs = seenAngles(j.line, j.img.width, j.basis, j.focal / s, j.vw, j.vh);
  const prof = { id: 'all', at: (az) => sampleHorizon(app.horizon, az).angle, dist: (az) => sampleHorizon(app.horizon, az).dist };
  j.res.push({ s, m: puzzleMatch(obs, [prof], { yawRange: j.yawRange, pitchRange: PUZZLE.pitch, columns: CIRCLE.columns }) });
}

/**
 * The search's answer: the best turn and scale, if it beats every other
 * clearly, checked by the usual look there (the puzzle round it with the
 * hazy skylines, then the precise fit with the zoom) — in the terms of a
 * look (yawDeg from yaw0, fov0 the field of view at 1× it was drawn with).
 */
function finishJob(j) {
  const pick = pickScaled(j.res, { minScore: j.yawRange >= 180 ? 0.65 : 0.5, spanDeg: j.halfFov });
  const base = { yaw0: j.yaw0, pitch0: j.pitch0, img: j.img, zoom: j.zoom, pos0: j.pos0, eye0: j.eye0, onGps: j.onGps,
    ms: Math.round(performance.now() - j.at),
    search: { yawRange: j.yawRange, why: j.why, pick, scales: j.res.map(r => ({ s: r.s, score: r.m?.score ?? null, yawDeg: r.m?.yawDeg ?? null })) } };
  const wpx = j.img.width / j.vw;
  const lookAt = (yaw, sc) => seeAndFit(j.img, turnBasis(j.basis, yaw, 0), j.focal / sc, j.vw, j.vh, (j.focal / sc) * DEG * wpx, true, 4, PUZZLE.yaw);
  let turn = pick.yawDeg, s = pick.s, r;
  if (pick.ok) r = lookAt(turn, s);
  else {
    // two directions all round fit about as well at a glance: each looked at closely (the puzzle round it, its
    // peaks fitted precisely), and the one that fits to a pixel taken — if it clearly does
    if (pick.reason !== 'ambiguous' || pick.rivalYawDeg == null) return { ok: false, yawOk: false, reason: pick.reason, line: j.line, fov0: j.fov0, ...base };
    const a = lookAt(pick.yawDeg, pick.s), c = lookAt(pick.rivalYawDeg, pick.rivalS ?? pick.s);
    const va = a.yawOk ? a.value ?? 0 : 0, vc = c.yawOk ? c.value ?? 0 : 0, top = Math.max(va, vc);
    // each close look searches round where it was taken: when two places well apart (CIRCLE.apartDeg) both end on
    // the same turn, the other's place fits best from either — no doubt between two places but one found twice.
    // (Two answers a few degrees apart are one place seen twice: their looks agree whatever is there.)
    const apart = Math.abs(wrap180(pick.yawDeg - pick.rivalYawDeg)) >= CIRCLE.apartDeg;
    const agree = apart && a.yawOk && c.yawOk && Math.abs(wrap180((a.yawDeg ?? 0) - pick.yawDeg - ((c.yawDeg ?? 0) - pick.rivalYawDeg))) <= CIRCLE.sameDeg;
    base.search.closer = { values: [Math.round(va * 1000) / 1000, Math.round(vc * 1000) / 1000], at: [pick.yawDeg, pick.rivalYawDeg], agree };
    // the sun, the moon or their glow, seen lately, on the side of one of the two only: that one
    const sa = a.yawOk ? skySays(j.yaw0 + (a.yawDeg ?? 0) - pick.yawDeg) : null, sc = c.yawOk ? skySays(j.yaw0 + (c.yawDeg ?? 0) - pick.rivalYawDeg) : null;
    const bySky = sa === 'yes' && sc !== 'yes' ? 'a' : sc === 'yes' && sa !== 'yes' ? 'c' : null;
    if (bySky) base.search.closer.sky = bySky;
    if (!bySky && (!(top > 0) || (!agree && Math.min(va, vc) / top > VERIFY.maxDistinct))) return { ok: false, yawOk: false, reason: 'ambiguous', line: j.line, fov0: j.fov0, ...base };
    if (bySky ? bySky === 'a' : va >= vc) r = a;
    else { r = c; turn = pick.rivalYawDeg; s = pick.rivalS ?? pick.s; }
  }
  const b = turnBasis(j.basis, turn, 0);
  // found at another scale, but the picture cannot tell that scale from a turn and a tilt: the lines as they
  // are, if they fit there too (a skyline that fits only at the other scale keeps it)
  if (Math.abs(Math.log(s)) >= 0.02 && !zoomKnown(r)) {
    const r1 = seeAndFit(j.img, b, j.focal, j.vw, j.vh, j.focal * DEG * wpx, true, 4, PUZZLE.yaw);
    if (r1.yawOk) { r = r1; s = 1; }
  }
  const fov0 = 2 * Math.atan(Math.tan((j.fov0 / 2) * DEG) * s) / DEG;
  // turning the view far round wants what a first lock wants: most of the land on the skyline, and an answer
  // that stands out where it was found — a fit on a third of the line is no reason to swing the view
  if (j.why !== 'scale' && r.yawOk && !firstLockOk(r)) return { ...r, ...base, ok: false, yawOk: false, reason: 'unclear', yawDeg: (r.yawDeg ?? 0) - turn, fov0, s, circle: j.yawRange >= 180 };
  // nor where the sun, the moon or their glow, seen lately, say the view cannot point
  if (r.yawOk && skySays(j.yaw0 + (r.yawDeg ?? 0) - turn) === 'no') return { ...r, ...base, ok: false, yawOk: false, reason: 'sky', yawDeg: (r.yawDeg ?? 0) - turn, fov0, s, circle: j.yawRange >= 180 };
  return { ...r, ...base, yawDeg: (r.yawDeg ?? 0) - turn, fov0, ppd: (j.focal / s) * DEG * wpx, s, circle: j.yawRange >= 180 };
}

/** A whole search at once (the Align button; Auto scale switched on). */
function runJobNow(opts) {
  const j = startJob(opts);
  if (!j) return null;
  if (!j.usable) return { ok: false, yawOk: false, reason: 'covered', line: j.line };
  while (j.i < j.scales.length) stepJob(j);
  return finishJob(j);
}

/**
 * What a search found, taken: the view turned there at once (and held), and
 * — while Auto scale is on — the lines scaled to it when it is out by more
 * than a percent or so. Returns { turnedDeg, scaled } for the toast.
 */
function takeFound(r) {
  const t = app.tracker;
  // the scale measured while the view is held where the hand put it — or turned outside the band round the compass
  // it follows: the scale only, the view stays
  const keepTurn = (!!anchor || !inBand(r.yaw0 + r.yawDeg)) && r.search?.why === 'scale';
  const turnedDeg = keepTurn ? 0 : wrap180(r.yawDeg);
  if (!keepTurn) {
    t.manualYaw = wrap180(r.yaw0 + r.yawDeg);
    t.manualPitch = clamp(r.pitch0 + r.pitchDeg, -10, 10);
    yawF.reset(t.manualYaw, yawVar(r));
    pitchF.reset(t.manualPitch, pitchVar(r));
    lastLock = performance.now();
    misses = 0; wideMisses = 0; announced = true;
    if (r.skyline) lastSkyline = r.skyline;
    t.addMarker('align', headingNow());
  }
  let scaled = null;
  const zSure = zoomKnown(r);
  const fov = 2 * Math.atan(Math.tan((r.fov0 / 2) * DEG) / (zSure ? r.z : 1)) / DEG;
  const now = settings.vFovDeg;
  if (settings.autoScale !== false && (Math.abs(Math.log(r.s ?? 1)) >= 0.02 || zSure) && Math.abs(fov - now) >= Math.max(0.5, 0.01 * now)) {
    scaled = setFov(fov, r.circle ? 'search' : 'scale');
  } else {
    learnFrom(r);
  }
  setState(settings.autoAlign === false ? 'off' : 'locked');
  ui.setCalReadout(t.manualYaw);
  ui.hint(false);
  invalidate();
  return { turnedDeg, scaled };
}

/**
 * A search found the skyline: take it, and say so. Asked for (the Align
 * button), the view is then held there as after a drag. Held where the hand
 * put it, a scale search's fit must lie within reach of that to count.
 */
function foundBySearch(r) {
  if (anchor && r.search?.why === 'scale' && Math.abs(wrap180(r.yaw0 + r.yawDeg - anchor.yaw)) > yawReach(performance.now())) {
    ui.toast('Auto scale is on: the lines are scaled to the skyline as soon as it shows clearly.', { ttl: 4000 });
    return;
  }
  // following the compass: a search Align began by itself takes nothing outside the band (⌖, asked for, does)
  if (!['button', 'scale'].includes(r.search?.why) && !inBand(r.yaw0 + r.yawDeg)) return;
  const { turnedDeg, scaled } = takeFound(r);
  if (r.search?.why === 'button') anchorView('align');
  const sc = scaled ? ` Lines scaled to ${scaled.to}° (they were ${scaled.from}°).` : '';
  if (r.search?.why === 'scale') {
    ui.toast(scaled ? `Lines scaled to the skyline: field of view ${scaled.to}° (it was ${scaled.from}°).`
      : 'Auto scale is on — the lines already match the skyline’s scale.', { ttl: 4000 });
  } else {
    const far = Math.abs(turnedDeg);
    ui.toast(far >= 8 ? `Found the skyline ${Math.round(far)}° round from where the compass pointed — aligned there.${sc}`
      : `Aligned to the ridge.${sc}`, { ttl: 5000 });
  }
}

const searchFailed = {
  weak: 'Looked all the way round: no part of the skyline fits clearly (cloud, fog or dark?) — drag to align by hand.',
  ambiguous: 'Looked all the way round: two directions fit about as well (a fjord looks alike both ways) — drag close by hand, then tap again.',
  unclear: 'Looked all the way round: a possible match, but too little of the skyline fits it to turn there — drag close by hand, then tap again.',
  sky: 'Looked all the way round: the best match is where the sun, the moon or their glow says the view cannot point — not taken. Drag close by hand, then tap again.',
  covered: 'Trees, cloud or fog hide too much of the skyline — drag to align by hand.',
};

/** Auto scale switched on (app/lens.js): measure the scale now, near where the view is turned. */
function scaleNow() {
  fovSeen.length = 0;
  if (!usable()) return;
  setTimeout(() => {
    if (!usable()) return;
    let r = null;
    try { r = runJobNow({ yawRange: PUZZLE.yaw, why: 'scale' }); } catch (e) { console.warn('[SkylineAR] align: scale', e); }
    alignHooks.last = r && strip(r, performance.now());
    if (r?.yawOk) foundBySearch(r);
    else ui.toast('Auto scale is on: the lines are scaled to the skyline as soon as it shows clearly.', { ttl: 4000 });
  }, 40);
}
lensHooks.autoOn = scaleNow;

/** A look's result without its pictures and arrays (for alignHooks.last). */
const strip = (r, at) => ({ ...r, y: undefined, conf: undefined, img: undefined, line: undefined, matched: undefined, pred: undefined, skyMask: undefined, at });

/** The turn the view is corrected by, kept within ±180° (the filter's memory with it). */
function keepYawRound() {
  const t = app.tracker;
  if (Math.abs(t.manualYaw) <= 180) return;
  const sh = 360 * Math.sign(t.manualYaw);
  t.manualYaw -= sh;
  if (yawF.x != null) yawF.x -= sh;
  yawF.pending = yawF.pending.map(v => v - sh);
  yawF.out = yawF.out.map(v => v - sh);
}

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
  rateNow = rate;
  if (rate > 12) { steadySince = 0; return false; }
  if (!steadySince) steadySince = now;
  return now - steadySince > 300;
}

/** The filters brought up to now (the compass's error may have wandered since the last look). */
function predictTo(now) {
  const dt = Math.max(0, (now - predictAt) / 1000);
  predictAt = now;
  yawF.predict(dt); pitchF.predict(dt);
}

/** Verdicts by which a sighting of the sun or moon moved the view. */
const TOOK = ['init', 'accept', 'reset', 'verified', 'again'];

/**
 * The sun or moon followed now — in the picture (seen within holdMs), and the view aligned to it or moved by a
 * sighting of it within keepMs: 'sun' | 'moon', or null. It leads while followed: looked for several times a second
 * (tick), also while a few sightings are set aside (the compass moved: three alike, and the view follows them).
 */
function skyLive(now = performance.now()) {
  for (const kind of ['moon', 'sun']) {
    if (now - skyFoundAt[kind] < SKY.holdMs && (anchor?.src === kind || now - skyTookAt[kind] < SKY.keepMs)) return kind;
  }
  return null;
}

/**
 * The sun or moon followed (skyLive): looked for between the looks at the skyline, every trackMs, the phone only
 * roughly still — so the view stays on it while the hand wobbles and the gyroscope drifts. True if it looked.
 */
function followSky(now) {
  if (!skyLive(now) || rateNow > SKY.trackRate || now - lastSkyAt < SKY.trackMs) return false;
  lastSkyAt = now;
  busy = true;
  let rs = null;
  try { predictTo(now); rs = measureSky(); } catch (e) { console.warn('[SkylineAR] align: the sun and the moon', e); }
  busy = false;
  let verdict = 'none';
  try { if (rs?.sky) verdict = useSky(rs, now); } catch (e) { console.warn('[SkylineAR] align: the sun and the moon', e); }
  if (yawF.locked && TOOK.includes(verdict)) { lastLock = now; setState('locked'); }
  return true;
}

/**
 * What leads the view now, following the compass (for the readout): 'moon' or 'sun' (followed by Align), 'gyro' (the
 * phone tilted: the gyroscope carries it, the compass waits), or 'compass'. Null when the compass does not lead.
 */
export function viewLead() {
  const t = app.tracker;
  if (!leads() || !(t instanceof OrientationTracker)) return null;
  const sky = settings.autoAlign !== false && usable() ? skyLive() : null;
  return sky ?? (t.compassWeight() <= 0 ? 'gyro' : 'compass');
}

/** The sky model on or off as Settings say; when on, the whole camera picture for it now and then. */
function feedSkyModel(now) {
  if (!settings.aiSky) { if (maskState().on) stopMask(); return; }
  if (!maskState().on) startMask();
  if (!wantsPicture(now)) return;
  const g = grab(false, MASK_W);
  if (g) askMask(g.img, { basis: app.tracker.getBasis({ smooth: false }), focal: g.focal, vw: g.vw, vh: g.vh, pitchCorr: app.tracker.manualPitch ?? 0 });
}

// ---------------------------------------------------------------------------
// What the camera sees (sees.js), read from each answer of the sky model: the
// line Show what Align sees draws, the line of text under the compass, and
// whether Align looks wide at all (only while the model sees mountains).
// ---------------------------------------------------------------------------

let topCache = null;            // { h, reach, step, top: Float32Array } — the highest the terrain stands within reach, per bearing

/** The highest the terrain stands within `reach`° of each bearing (degrees), from the skyline worked out here. */
function terrainTop(reach) {
  const h = app.horizon;
  if (!h) return null;
  if (!topCache || topCache.h !== h || topCache.reach !== reach) {
    const step = 0.5, n = Math.round(360 / step), el = new Float32Array(n), top = new Float32Array(n).fill(-90);
    for (let i = 0; i < n; i++) el[i] = sampleHorizon(h, i * step).angle;
    const k = Math.ceil(reach / step);
    for (let i = 0; i < n; i++) for (let j = -k; j <= k; j++) top[i] = Math.max(top[i], el[(i + j + n) % n]);
    topCache = { h, reach, step, top };
  }
  const { step, top } = topCache;
  return (az) => top[Math.round((((az % 360) + 360) % 360) / step) % top.length];
}

let waiting = null;             // why Align by itself is not looking: 'no-mountains'

/** A setting that bears on the readout changed (Show what Align sees, the sky model, Align by itself). */
export function seesChanged() {
  if (!settings.showAlignSeen) renderer.alignSees = null;
  showSees();
}

/** The line of text under the compass, while Show what Align sees is on in the camera view. */
function showSees() {
  const el = $('seesInfo');
  if (!el) return;
  const on = !!settings.showAlignSeen && app.running && app.mode === 'ar';
  el.classList.toggle('hidden', !on);
  if (on) el.textContent = seesText(settings.aiSky ? seesNow() : null, { state: $('btnAlign').dataset.auto, last: alignHooks.last, waiting, model: !!settings.aiSky, sky: skyText() });
}

onMask((m) => {
  // within the compass's doubt until Align has locked, then a little either way of where it says the camera points
  const s = noteSees(m, { eyeM: app.horizon?.obsElev ?? 2, top: terrainTop(yawF.locked && !waiting ? 3 : PUZZLE.yaw + 25) });
  alignHooks.sees = s;
  renderer.alignSees = settings.showAlignSeen ? s : null;
  showSees();
  invalidate();
});

function tick() {
  const now = performance.now();
  // following the compass while the view is aligned to what the camera saw: a jump of the compass's own (a magnet
  // passed, a tilted start put right) does not move it (sensors.js)
  if (app.tracker instanceof OrientationTracker) app.tracker.keepView = leads() && (!!anchor || yawF.locked);
  // the big map over the camera view: nothing to look at — and the map wants the phone's time. Align, the sky model
  // and the search all round wait (the search's picture would be old by then); what Align holds stays as it is.
  if (mapCovers()) { lastSensor = null; job = null; return; }
  // the sky model reads the camera whenever the camera view is up — for the Align button too, Align by itself off;
  // and the view starts from the correction kept for where you stand
  if (usable()) {
    try { feedSkyModel(now); } catch (e) { console.warn('[SkylineAR] sky model', e); }
    try { recallHere(); } catch (e) { console.warn('[SkylineAR] kept correction', e); }
  }
  if (settings.autoAlign === false || !usable()) { setState('off'); lastSensor = null; return; }
  const t = app.tracker;
  // the hold let go (a gap in the readings, old markers): so does the anchor — following the compass there is no hold,
  // and what you set stays (on top of the compass)
  if (anchor && !t.held && !leads()) dropAnchor();
  syncBand();
  // held on the sun or moon: while it is in the picture. Out of it a while, the contour lines are trusted again — the
  // gyroscope drifts — and the sun or moon is used again when it is back (useSky).
  if (anchor && KIND[anchor.src] && now - Math.max(anchor.at, skyFoundAt[anchor.src]) > SKY.holdMs) {
    const kind = anchor.src;
    dropAnchor();
    skyHeld = kind;
  }
  if (now - (app.alignTouchedAt ?? -1e9) < PAUSE_AFTER_DRAG_MS) {
    setState('paused');
    // the hand is at it: start again from wherever it leaves the view
    if (anchor) { anchor.yaw = t.manualYaw; anchor.pitch = t.manualPitch; anchorFilters(); }
    else {
      yawF.reset(t.manualYaw, 0.6);
      pitchF.reset(t.manualPitch, 0.4);
      yawF.locked = false; pitchF.locked = false;
    }
    job = null; wideMisses = 0;
    return;
  }
  if (anchor) job = null;                       // put right by hand: no searching elsewhere
  // a search all the way round under way: the picture first, then one scale a look, then the check
  if (job) {
    if (job.touched !== (app.alignTouchedAt ?? null)) job = null;       // a drag took over
    else {
      busy = true;
      try {
        if (job.pending) {
          job = startJob(job.pending);
          if (job && !job.usable) job = null;
        } else if (job.i < job.scales.length) stepJob(job);
        else {
          const r = finishJob(job);
          job = null;
          alignHooks.last = strip(r, now);
          if (r.yawOk) foundBySearch(r);
        }
      } catch (e) { console.warn('[SkylineAR] align: the search all round', e); job = null; }
      busy = false;
      lastAt = now;
      if (!yawF.locked) setState('searching');
      return;
    }
  }
  const isSteady = steady(now);
  const every = yawF.locked && yawF.out.length === 0 ? 1000 : 500;
  const due = isSteady && !busy && now - lastAt >= every;
  // the sun or moon followed: looked for several times a second between the looks (the moon leads while it is seen)
  if (!due && !busy && followSky(now)) return;
  if (!due) {
    if (!yawF.locked) setState('searching');
    return;
  }
  lastAt = now;
  predictTo(now);
  // put right by hand: near, a little either way — and now and then wide, only to tell whether the camera sees
  // the skyline clearly elsewhere; locked and agreeing: near; otherwise — or after three misses near — wide (the puzzle)
  const peek = !!anchor && now - (anchor.peekAt ?? anchor.at) >= ANCHOR.peekEveryMs;
  if (peek) anchor.peekAt = now;
  const near = !peek && (!!anchor || (yawF.locked && yawF.out.length === 0 && misses < 3));
  // a wide look matches the camera's skyline to the terrain's ridges: not while the model sees no mountains — the
  // forest's tops and the clouds' edges alone are no ridges (with the model off, or no answer yet, it looks anyway)
  const sees = settings.aiSky ? seesNow() : null;
  const was = waiting;
  waiting = !near && sees && !sees.sees ? 'no-mountains' : null;
  if (waiting !== was) showSees();
  if (waiting) {
    // no mountains to match: the sun or the moon may still be seen (at night, the moon is all there is)
    let rs = null;
    busy = true;
    try { rs = measureSky(); } catch (e) { console.warn('[SkylineAR] align: the sun and the moon', e); }
    busy = false;
    if (rs?.sky) useSky(rs, now);
    if (!yawF.locked) setState('searching');
    else if (skySeen?.at === now && ['init', 'accept', 'reset', 'verified'].includes(skySeen.verdict)) setState('locked');
    return;
  }
  busy = true;
  let r = null;
  // put right by hand: a near look only a little wider than the reach — a skyline of like tops (seven sisters
  // in a row) fits one top over too, 2–3° along, and that need not be looked at
  const nearDeg = anchor ? clamp(yawReach(now) + 0.5, 1.5, leads() ? ANCHOR.compassReachDeg + 1 : ANCHOR.fine) : 4;
  // following the compass, a wide look searches the band round it; now and then — the band seeing the skyline but
  // fitting it nowhere — the whole ±45°, only to tell where it fits (not taken: noteOutside), and again till sure
  const full = leads() && !near && !anchor && ((outside.length > 0 && outside.length < 3) || (wideMisses >= CIRCLE.afterMisses && now - fullAt >= BAND.peekEveryMs));
  if (full) fullAt = now;
  try { r = measure(!near, anchor && near ? { near: nearDeg } : full ? { reach: PUZZLE.yaw } : {}); } catch (e) { console.warn('[SkylineAR] align by itself:', e); }
  busy = false;
  alignHooks.last = r && strip(r, now);
  if (!r) return;
  misses = r.yawOk ? 0 : near && !anchor ? misses + 1 : misses;
  // a near look too partial to be sure of, but steady, while the view is held where it was put (it still counts
  // as a miss above: a steady fit can be had on the wrong skyline too, and three misses look wide again)
  const steadyNear = near && yawF.locked && t.held && !r.yawOk && tracks(r);
  // wide looks that see the skyline but fit it nowhere within reach: three in a row, and it looks all the way round
  if (!near && !anchor) {
    // (one that fits only flatly or loosely within reach counts too when the camera's own line has shape — a
    // skyline of mountains no stretch within reach matches; a flat one, a sea's or a far coast's, does not)
    wideMisses = r.yawOk ? 0 : lineUsable(r.line) && (shapedMiss(r) || !['covered', 'no-skyline', 'featureless'].includes(r.reason)) ? wideMisses + 1 : wideMisses;
    if (wideMisses >= CIRCLE.afterMisses && now - lastJobAt >= CIRCLE.everyMs && !leads()) {
      wideMisses = 0; lastJobAt = now;
      job = { pending: { yawRange: 180, why: 'auto' }, touched: app.alignTouchedAt ?? null };
    }
  }
  // the measured turn, on the filter's side of ±180°
  const zYaw = r.yaw0 + r.yawDeg, zNear = yawF.x != null ? yawF.x + wrap180(zYaw - yawF.x) : wrap180(zYaw);
  let verdict = 'skip';
  if (r.yawOk) {
    if (anchor) verdict = anchoredUpdate(r, zNear, now);
    else if (!yawF.locked) verdict = firstLockOk(r) ? yawF.update(zNear, yawVar(r)) : 'skip';
    else if (yawF.inGate(zNear, yawVar(r)) || !t.held || clearFit(r)) verdict = yawF.update(zNear, yawVar(r));
  } else if (steadyNear) {
    // too partial to be sure of, but steady: held where it was put, the view is kept on it — within reach
    if (anchor) verdict = anchoredUpdate(r, zNear, now);
    else if (yawF.inGate(zNear, trackVar(r))) verdict = yawF.update(zNear, trackVar(r));
  }
  if (verdict === 'outside') {
    noteOutside(zNear, r);
    const b = band();
    if (alignHooks.last && b) Object.assign(alignHooks.last, { outsideDeg: wrap180(zNear - b.center), bandDeg: b.half });
  }
  const took = verdict === 'init' || verdict === 'accept' || verdict === 'reset';
  if (!anchor) {
    // the tilt: from the same fits as the turn (a new lock starts it there); a flat horizon levels it on its own
    if (verdict === 'init' || verdict === 'reset') pitchF.reset(r.pitch0 + r.pitchDeg, pitchVar(r));
    else if (verdict === 'accept' || flatFit(r)) pitchF.update(r.pitch0 + r.pitchDeg, pitchVar(r) * (r.yawOk ? 1 : thin(r)));
  }
  // what the fits say about the field of view and where you stand: only from fits the view was moved by
  if (took) { try { learnFrom(r); } catch (e) { console.warn('[SkylineAR] align: learning', e); } }
  if (took && yawF.locked) keepCorrection(yawF.x, 'auto');
  if (took) {
    lastLock = now;
    if (r.skyline) lastSkyline = r.skyline;
    // a known marker: on a new lock, and now and then while it keeps agreeing
    const t = app.tracker, newest = t.markers[t.markers.length - 1];
    if (verdict !== 'accept' || !newest || now - newest.at > MARKER_EVERY_MS) t.addMarker('auto', headingNow());
  }
  if (verdict === 'init' && !announced) {
    announced = true;
    const big = Math.abs(r.yaw0 + r.yawDeg) >= 8;
    ui.toast(leads() ? `Aligned to the skyline by itself — ${Math.abs(r.yaw0 + r.yawDeg).toFixed(1)}° from the compass. The compass still leads.`
      : big ? `Aligned to the skyline by itself — the compass was ${Math.round(Math.abs(r.yaw0 + r.yawDeg))}° off here. Held from now on.`
      : 'Aligned to the skyline by itself, and held there.', { ttl: 3500 });
  }
  // the sun, the moon and the glow in the same picture: one more measure beside the skyline's
  try { useSky(r, now); } catch (e) { console.warn('[SkylineAR] align: the sun and the moon', e); }
  setState(yawF.locked && now - lastLock < 12000 ? 'locked' : 'searching');
}

const KIND = { sun: 'sun', moon: 'moon' };

/**
 * The sun or the moon seen (lookAtSky) — one more measure of the compass's error, beside the skyline's fits in
 * the same filter. Near where the view puts it (SKY.nearDeg) and not yet held, it locks the view as skyline fits
 * do (three pictures agreeing); held and agreeing, it sharpens the hold. Held but disagreeing, the skyline is
 * looked at where the sun or moon puts the view: if it fits there clearly, both say so and the view goes there; if
 * there is no skyline to say (at night), the filter weighs it as it weighs fits (three agreeing move the hold); if
 * the skyline holds where it is, the light is not taken — a lamp or a window can shine where the moon should be.
 * Far from where the view puts it, it is taken only if the skyline fits there. Put right by hand, the view follows
 * it only within the anchor's reach, as it follows clear fits. Whatever is not taken is offered: "possible moon
 * found", ringed in the picture — a tap on it aligns the view there (takeSky) and holds it on the moon, until the
 * moon has been out of the picture a while (tick lets go: the contour lines lead) — and back in the picture after
 * the gyroscope drifted, the view is aligned to it again. The glow, plainly at right angles to the sun's line from
 * where Align holds the view twice in a row, lets the hold go and looks all the way round (finishJob takes only what
 * agrees with it).
 */
function useSky(r, now) {
  const sky = r.sky;
  if (!sky) return 'none';
  if (sky.glow && useGlow(sky.glow, r, now)) return 'glow-across';
  // two alike where the sun or moon should be: offered, for you to say which (a tap on it aligns there)
  const twin = sky.bodies?.find(b => b.alts?.length);
  if (!sky.fix && twin) offerSky(twin.kind, twin.alts.map(a => ({ az: a.seenAz, el: a.seenEl, r: a.dDeg / 2, zYaw: r.yaw0 - a.turnDeg, zPitch: r.pitch0 + a.tiltDeg })), now, true);
  const f = sky.fix;
  if (!f) return 'none';
  // (the picture lags the motion sensors a little: turning, where it was seen is that much less sure)
  const z = r.yaw0 - f.turnDeg, zp = r.pitch0 + f.tiltDeg, v = f.sigmaDeg ** 2 + (rateNow * SKY.lagS) ** 2;
  skyFoundAt[f.kind] = now;
  const again = skySeen && now - skySeen.at < SKY.keepMs && skySeen.kind === f.kind && Math.abs(wrap180(z - skySeen.zYaw)) <= 1;
  skySeen = { kind: f.kind, zYaw: z, zPitch: zp, varYaw: v, at: now, n: again ? skySeen.n + 1 : 1, offDeg: wrap180(z - (yawF.x ?? app.tracker.manualYaw)) };
  const fx = { f, z, zp, v, again: again && skySeen.n >= 2, now,
    offer: (plain = false) => offerSky(f.kind, [{ az: f.seenAz, el: f.seenEl, r: f.dDeg / 2, zYaw: z, zPitch: zp }], now, plain),
    // Near where the view puts it (the compass and the corrections, give or take what a house does to a compass)
    // — following the compass, within the band round it: the sun or moon, surely — Align may take it by itself.
    // Farther, it may be a lamp or a reflection at its height: only if the skyline agrees with it there (and,
    // following the compass, only within the band); else it is offered — "possible moon found", yours to say.
    near: Math.abs(f.turnDeg) <= SKY.nearDeg && inBand(z) };
  let verdict;
  if (anchor) verdict = skyHeldBy(fx);
  else if (skyHeld === f.kind && fx.near && yawF.locked && !yawF.inGate(z, v)) {
    // aligned to it before, and back in the picture away from where the view drifted to (the contour lines led
    // meanwhile): aligned to it again, once seen twice alike
    verdict = fx.again ? 'again' : 'wait';
    if (fx.again) takeSky(f.kind, z, zp, 'again');
  } else verdict = skyFree(r, fx);
  skySeen.verdict = verdict;
  if (TOOK.includes(verdict)) skyTookAt[f.kind] = now;
  return verdict;
}

/** The glow seen plainly (glowCue): noted; held across it twice in a while (no anchor), the view is looked for all round. True then. */
function useGlow(g, r, now) {
  glowSeen = { zYaws: g.headings.map(h => r.yaw0 - wrap180(h - g.heading)), at: now, ...g };
  const across = yawF.locked && !g.headings.some(h => Math.abs(wrap180(g.heading - h)) <= GLOW.agreeDeg);
  glowSeen.agrees = !across;
  if (!across || anchor || leads()) { glowOff = 0; return false; }
  if (now - glowOff >= SKY.glowAgainMs) { glowOff = now; return false; }
  glowOff = 0;
  yawF.reset(); pitchF.reset(); misses = 3; wideMisses = 0;
  if (!job) { lastJobAt = now; job = { pending: { yawRange: 180, why: 'glow' }, touched: app.alignTouchedAt ?? null }; }
  ui.toast(`The sun’s glow (toward ${compassWords(g.sunAz)}) says the view is turned well off where it is held — looking all the way round.`, { ttl: 4500 });
  return true;
}

/** The sun or moon seen while the view is held (anchored): its verdict. */
function skyHeldBy({ f, z, zp, v, again, near, now, offer }) {
  const off = wrap180(z - anchor.yaw);
  if (Math.abs(off) <= yawReach(now)) {
    const verdict = yawF.update(anchor.yaw + off, v);
    if (verdict === 'accept') { lastLock = now; clearSkyAsk(); }
    return verdict;
  }
  if (KIND[anchor.src] && near) {
    // put there by the sun or moon: it follows them — back in the picture after the gyroscope drifted, or the other one
    if (!again) return 'wait';
    takeSky(f.kind, z, zp, 'again');
    return 'again';
  }
  // put right by hand (or far from where the sun or moon held it): followed within reach, as clear fits are;
  // farther, offered — yours to say
  offer(true);
  return 'shown';
}

/** The sun or moon seen with nothing holding the view: taken into the filter, checked against the skyline, or offered. */
function skyFree(r, { f, z, zp, v, near, now, offer }) {
  let verdict, zUse = z, zpUse = zp, vUse = v;
  if (near && (!yawF.locked || yawF.inGate(z, v))) verdict = yawF.update(z, v);
  else {
    // held elsewhere, or far from where the view puts it: does the skyline fit where the sun or moon puts the view?
    let there = null;
    try { there = r.img && seeAndFit(r.img, turnBasis(r.basis, f.turnDeg, f.tiltDeg), r.focal, r.vw, r.vh, r.ppd, false, 4); } catch (e) { console.warn('[SkylineAR] align: the skyline where the sun or moon says', e); }
    if (there?.yawOk && firstLockOk(there) && inBand(z + (there.yawDeg ?? 0))) {
      zUse = z + (there.yawDeg ?? 0); zpUse = zp + (there.pitchDeg ?? 0); vUse = yawVar(there);
      yawF.reset(zUse, vUse);
      verdict = 'verified';
    } else if (!near) verdict = 'unsure';
    else if (!r.yawOk) verdict = yawF.update(z, v);
    else verdict = 'held';
  }
  const took = ['init', 'accept', 'reset', 'verified'].includes(verdict);
  if (verdict !== 'accept' && took) pitchF.reset(zpUse, vUse);
  else if (verdict === 'accept') pitchF.update(zpUse, vUse);
  // not taken (yet): offered — a tap on it aligns there at once
  if (!took) { offer(verdict === 'held' || verdict === 'unsure'); return verdict; }
  clearSkyAsk();
  lastLock = now;
  if (yawF.locked) keepCorrection(yawF.x, 'sky');
  if (verdict !== 'accept') {
    app.tracker.addMarker('auto', headingNow());
    announced = true;
    const off = Math.abs(wrap180(zUse)), moved = Math.abs(skySeen.offDeg).toFixed(1);
    ui.toast(verdict === 'verified' ? `The ${KIND[f.kind]} and the skyline agree the view was ${moved}° off — aligned there.`
      : verdict === 'reset' ? `The ${KIND[f.kind]} says the compass has moved ${moved}° — the view follows it.`
      : `Aligned to the ${KIND[f.kind]} by itself${off >= 8 ? ` — the compass was ${Math.round(off)}° off here` : ''}.${leads() ? ' The compass still leads.' : ' Held from now on.'}`, { ttl: 4000 });
  }
  return verdict;
}

/** Offer a sun or moon that was not taken by itself: drawn where it was seen, "possible moon found — tap to align". */
function offerSky(kind, items, now, plain = false) {
  const t = app.tracker;
  const fresh = !skyAsk || now - skyAsk.at > SKY.askMs || skyAsk.kind !== kind;
  skyAsk = { kind, at: now, since: fresh ? now : skyAsk.since, told: fresh ? false : skyAsk.told, items };
  // said in a toast too (the ring alone is easy to miss): at once where it plainly disagrees (two alike, the view
  // put elsewhere by hand, the skyline against it), else once it has stood a few seconds — not for the first
  // sightings Align takes by itself a moment later; and not again for half a minute
  if (!skyAsk.told && (plain || now - skyAsk.since >= SKY.tellMs) && now - skyAskToldAt > 30000) {
    skyAsk.told = true;
    skyAskToldAt = now;
    ui.toast(items.length > 1 ? `${items.length} possible ${KIND[kind]}s found — tap the right one to align the view to it.`
      : `Possible ${KIND[kind]} found — tap it to align the view to it.`, { ttl: 4000 });
  }
  // where it was seen, as the view then was (yaw, pitch: the corrections then): a drag since moves the ring along
  renderer.skyAsk = { at: now, kind, yaw: t?.manualYaw ?? 0, pitch: t?.manualPitch ?? 0, items: items.map(({ az, el, r }) => ({ az, el, r })) };
  alignHooks.skyAsk = skyAsk;
  invalidate();
}

function clearSkyAsk() {
  skyAsk = null;
  renderer.skyAsk = null;
  alignHooks.skyAsk = null;
}

/**
 * Align to the sun or the moon: the view turned and tilted so the drawn one sits where the camera saw it, and held
 * there — an anchor of its own, while it is in the picture (small clear skyline fits followed too). Out of the
 * picture a while, the hold lets go and the contour lines lead (tick): the gyroscope carries the view, and drifts;
 * back in the picture, the view is aligned to it again (useSky). The correction is kept for the place.
 */
function takeSky(kind, zYaw, zPitch, how) {
  const t = app.tracker;
  if (!(t instanceof OrientationTracker)) return;
  const from = t.manualYaw;
  t.manualYaw = wrap180(zYaw);
  t.manualPitch = clamp(zPitch, -10, 10);
  anchorView(kind);
  lastLock = performance.now();
  t.addMarker(kind, headingNow());
  announced = true;
  clearSkyAsk();
  setState(settings.autoAlign === false ? 'off' : 'locked');
  ui.setCalReadout(t.manualYaw);
  ui.hint(false);
  invalidate();
  const moved = Math.abs(wrap180(t.manualYaw - from));
  ui.toast(how === 'tap' ? `Aligned to the ${KIND[kind]} you tapped${moved >= 1 ? ` — turned ${moved.toFixed(moved >= 10 ? 0 : 1)}°` : ''}. ${leads() ? 'Kept on top of the compass' : 'Held on it'}; it is checked again whenever it is in the picture.`
    : `The ${KIND[kind]} is in the picture again, ${moved.toFixed(1)}° from where the view had drifted — aligned to it again.`, { ttl: 4500 });
}

/**
 * A tap on the view at (x, y) CSS px: on a "possible moon" (or sun) offered there? Then align to it and say true.
 * renderer.skyAskHits holds where they were drawn last.
 */
export function approveSkyAt(x, y) {
  if (!skyAsk || performance.now() - skyAsk.at > SKY.askMs) return false;
  let best = null, bd = Infinity;
  for (const h of renderer.skyAskHits ?? []) {
    const onWords = h.label && Math.abs(x - h.label.x) <= h.label.hw && Math.abs(y - h.label.y) <= h.label.hh;
    const d = onWords ? 0 : Math.hypot(h.x - x, h.y - y);
    if (d < Math.max(36, h.r + 18) && d < bd) { bd = d; best = h; }
  }
  const it = best && skyAsk.items[best.i];
  if (!it) return false;
  takeSky(skyAsk.kind, it.zYaw, it.zPitch, 'tap');
  return true;
}

/** What the sun, the moon and the glow seen lately say of a compass correction z: 'yes', 'no', or null (nothing seen lately). */
function skySays(z, now = performance.now()) {
  if (skySeen && now - skySeen.at < SKY.keepMs) return Math.abs(wrap180(z - skySeen.zYaw)) <= Math.max(3, 3 * Math.sqrt(skySeen.varYaw)) ? 'yes' : 'no';
  if (glowSeen && now - glowSeen.at < SKY.glowKeepMs) return glowSeen.zYaws.some(g => Math.abs(wrap180(z - g)) <= GLOW.agreeDeg) ? 'yes' : 'no';
  return null;
}

/** A line for the readout under the compass: what the sun, the moon or the glow said lately, or ''. */
function skyText(now = performance.now()) {
  if (skyAsk && now - skyAsk.at < SKY.askMs) {
    const name = skyAsk.kind === 'moon' ? 'moon' : 'sun';
    return skyAsk.items.length > 1 ? `${skyAsk.items.length} possible ${name}s found — tap the right one to align` : `Possible ${name} found — tap it to align`;
  }
  if (skySeen && now - skySeen.at < 10000) {
    const name = skySeen.kind === 'moon' ? 'Moon' : 'Sun', off = Math.abs(skySeen.offDeg);
    const how = { held: ' — the skyline disagrees, left out', shown: ' — held where you put it', unsure: ' — too far to be sure of', again: ' — aligned to it again' }[skySeen.verdict] ?? '';
    return off < 1 ? `${name} seen where it should be (${off.toFixed(1)}°)${how}` : `${name} seen ${off.toFixed(1)}° from where the view puts it${how}`;
  }
  if (glowSeen && now - glowSeen.at < 10000) return `Sun’s glow toward ${compassWords(glowSeen.sunAz)}: the view ${glowSeen.agrees === false ? 'is turned across it' : 'agrees'}`;
  return '';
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
    if (Math.abs(d) > 0.005) { t.manualYaw += d * k; keepYawRound(); moved = true; }
  }
  if (pitchF.locked) {
    const d = pitchF.x - t.manualPitch;
    if (Math.abs(d) > 0.005) { t.manualPitch = clamp(t.manualPitch + d * k, -10, 10); moved = true; }
  }
  if (moved) { ui.setCalReadout(t.manualYaw); invalidate(); }
}

/**
 * Settings → Camera and compass → Follow the phone's compass switched: the tracker follows it (or holds again
 * after the next marker), and Align starts afresh round the view as it is.
 */
export function compassLeadsChanged() {
  const t = app.tracker;
  if (t instanceof OrientationTracker) t.setFollowCompass(leads());
  resetAutoAlign();
  invalidate();
}

/** Forget what it has learnt (the alignment was reset, or the view left the camera). */
export function resetAutoAlign() {
  dropAnchor();
  yawF.reset(); pitchF.reset();
  // following the compass: the band round what the view is corrected by now (after Reset, the compass itself)
  bandBase = app.tracker?.manualYaw ?? 0; outside.length = 0; bandToldAt = -1e9;
  syncBand();
  lastAt = 0; lastSensor = null; steadySince = 0; lastLock = 0; misses = 0; lastSkyAt = 0; predictAt = 0; rateNow = 0;
  wideMisses = 0; job = null; lastJobAt = -1e9;
  skySeen = null; glowSeen = null; glowOff = 0; skyHeld = null; skyAskToldAt = -1e9; skyTookAt.sun = skyTookAt.moon = -1e9;
  clearSkyAsk();
  fovSeen.length = 0; placeSeen.length = 0;
  setState(settings.autoAlign === false ? 'off' : 'searching');
}

/** The Align button: match now, look wide — all the way round if nothing fits near — and apply at once if sure. */
export function alignNow() {
  if (!usable()) {
    ui.toast('Align needs the live camera view.', { ttl: 3500 });
    return;
  }
  const r = measure(true, { reach: PUZZLE.yaw });     // asked for: the whole ±45°, whatever the compass says
  if (!r) { ui.toast('Camera frame not ready — try again.', { ttl: 3000 }); return; }
  const t = app.tracker;
  if (r.yawOk) {
    t.manualYaw = wrap180(r.yaw0 + r.yawDeg);
    t.manualPitch = clamp(r.pitch0 + r.pitchDeg, -10, 10);
    anchorView('align');                         // asked for: held there, as a drag would be
    lastLock = performance.now();
    if (r.skyline) lastSkyline = r.skyline;
    t.addMarker('align', headingNow());
    learnFrom(r);
    announced = true;
    setState(settings.autoAlign === false ? 'off' : 'locked');
    ui.setCalReadout(t.manualYaw);
    ui.hint(false);
    invalidate();
    ui.toast(`Aligned to the ridge — ${Math.round(r.coverage * 100)}% of the skyline agrees, to ${r.rmsDeg.toFixed(1)}°.`, { ttl: 3500 });
    return;
  }
  // no skyline to fit, but the sun or the moon in the picture: align to it
  const f = r.sky?.fix;
  if (f) {
    t.manualYaw = wrap180(r.yaw0 - f.turnDeg);
    t.manualPitch = clamp(r.pitch0 + f.tiltDeg, -10, 10);
    anchorView('align');
    lastLock = performance.now();
    t.addMarker('align', headingNow());
    announced = true;
    setState(settings.autoAlign === false ? 'off' : 'locked');
    ui.setCalReadout(t.manualYaw);
    ui.hint(false);
    invalidate();
    ui.toast(`Aligned to the ${KIND[f.kind]} — the skyline gave no clear fit; the ${KIND[f.kind]} is known to a hundredth of a degree, seen to about ${f.sigmaDeg.toFixed(1)}°.`, { ttl: 4500 });
    return;
  }
  if (flatFit(r)) {
    t.manualPitch = clamp(r.pitch0 + r.pitchDeg, -10, 10);
    pitchF.reset(t.manualPitch, pitchVar(r));
    invalidate();
    ui.toast('Levelled to the horizon. It is too flat to set the compass by: drag sideways to line it up.', { ttl: 5000 });
    return;
  }
  // the skyline is there, but fits nowhere within ±45°: look all the way round (and at other scales)
  if (lineUsable(r.line) && r.reason !== 'covered' && r.reason !== 'no-skyline') {
    ui.toast('No fit near the compass — looking all the way round…', { ttl: 2500 });
    job = null;
    setTimeout(() => {
      if (!usable()) return;
      let rr = null;
      try { rr = runJobNow({ yawRange: 180, why: 'button' }); } catch (e) { console.warn('[SkylineAR] align: the search all round', e); }
      alignHooks.last = rr && strip(rr, performance.now());
      if (rr?.yawOk) { foundBySearch(rr); return; }
      ui.toast(searchFailed[rr?.reason] ?? 'Looked all the way round: no confident match — drag to align by hand.', { error: true, ttl: 5500 });
    }, 40);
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

const r3 = (v) => Math.round(v * 1000) / 1000;

/** The sun and the moon for a frame record: from a look if there was one, else where they are and would be drawn. */
function skyRecord(sky, basis, focal, vw, vh) {
  if (!app.pos) return null;
  const now = skyNow();
  const bodies = sky?.bodies ?? ['sun', 'moon'].map((kind) => {
    const b = bodyNow(kind, now, app.pos.lat, app.pos.lon), p = toPicture(basis, focal, vw, vh, FRAME_W, b.az, b.el);
    return { kind, az: b.az, el: b.el, clearDeg: b.el - (app.horizon ? horizonAngleAt(app.horizon, b.az) : 0), pred: p ? { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 } : null };
  });
  const round = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 1000) / 1000 : v]));
  const moon = bodyNow('moon', now, app.pos.lat, app.pos.lon);
  return {
    bodies: bodies.map(round), fix: sky?.fix ? round(sky.fix) : null,
    glow: sky?.glow ? { ...round({ r2: sky.glow.r2, contrast: sky.glow.contrast, heading: sky.glow.heading, sunAz: sky.glow.sunAz }), headings: sky.glow.headings.map(h => r3(h)) } : null,
    moon: { fraction: r3(moon.fraction), waxing: moon.waxing },
    lately: skySeen ? { ...round(skySeen), ageS: Math.round((performance.now() - skySeen.at) / 1000), at: undefined } : null,
  };
}

/** What the latest look concluded, for a frame record: its verdict, the turn it measured, and how it stood out. */
function lastLook(l) {
  const rnd = (v, k = 100) => (Number.isFinite(v) ? Math.round(v * k) / k : null);
  return { ok: l.ok, yawOk: l.yawOk, reason: l.reason ?? null, wide: !!l.wide, yawDeg: rnd(l.yawDeg), yaw0: rnd(l.yaw0),
    score: l.puzzle ? rnd(lookScore(l), 1000) : null, distinct: l.puzzle ? rnd(lookDistinct(l), 1000) : null,
    coverage: rnd(l.coverage, 1000), rmsDeg: rnd(l.rmsDeg, 1000), sharp: rnd(l.sharp, 1000), verified: l.verified?.tried ?? null,
    search: l.search ? { why: l.search.why, closer: l.search.closer ?? null } : null, outlines: l.outlines ?? null,
    age: Math.round(performance.now() - (l.at ?? 0)) };
}

/**
 * Save what Align sees, for tuning it: the whole camera picture (at twice
 * the analysis size, whatever the zoom), the drawn skyline, the pose and the
 * match, in one JSON file.
 */
export function saveAlignFrame() {
  if (!usable()) { ui.toast('Open the camera view first, and point it at the mountains.', { ttl: 3500 }); return; }
  const rec = frameRecord({ look: true });
  if (!rec) { ui.toast('Camera frame not ready — try again.', { ttl: 3000 }); return; }
  const { doc, canvas: cv, look: r } = rec;
  doc.image = cv.toDataURL('image/jpeg', 0.92);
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

/**
 * The camera picture now (whole, 640 wide, on a canvas) and what goes with
 * it: where the phone pointed and stood, the view, the drawn skyline (in rows
 * at the analysis size), the hold and its markers, the sky model's state —
 * and, with `look`, what a wide look makes of it (line, candidates, match).
 * For Save frame and for collecting frames for the sky model. Null when
 * there is no picture yet.
 */
export function frameRecord({ look = false } = {}) {
  if (!usable()) return null;
  const g = grab(false, FRAME_W * 2);
  const r = look ? measure(true) : null;
  if (!g || (look && !r)) return null;
  const { img: big, vw, vh, focal } = g;
  const cv = document.createElement('canvas');
  cv.width = big.width; cv.height = big.height;
  cv.getContext('2d').putImageData(big, 0, 0);
  const basis = app.tracker.getBasis({ smooth: false });
  const pts = projectSkylinePoints(app.horizon, basis, focal, vw, vh, SAVE_EXT_DEG + 1);
  const ppd = focal * DEG * (FRAME_W / vw);
  const ext = Math.ceil(SAVE_EXT_DEG * ppd) + 4;
  const rows = drawnRows(pts, vw, FRAME_W, ext);
  const round = (a) => Array.from(a, v => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null));
  // the terrain's inner outlines there too (outlines.js), each from its first column to its last, with how far off
  // each column of it is — down to 300 m, nearer than Align uses them, to try other limits on
  const outlines = outlineCurves(app.horizon?.ridges ?? [], basis, focal, vw, vh, FRAME_W, ext, { minDistM: 300 }).map((c) => {
    let a = 0, b = c.y.length - 1;
    while (a <= b && !Number.isFinite(c.y[a])) a++;
    while (b >= a && !Number.isFinite(c.y[b])) b--;
    return { from: a - ext, rows: round(c.y.subarray(a, b + 1)), dist: Array.from(c.geo.d.subarray(a, b + 1), v => (Number.isFinite(v) ? Math.round(v) : null)) };
  });
  const t = app.tracker;
  const doc = {
    kind: 'skylinear-align-frame', version: 8, at: new Date().toISOString(),
    app: { version: APP_VERSION, autoAlign: settings.autoAlign !== false, autoScale: settings.autoScale !== false, aiSky: !!settings.aiSky,
      showAlignSeen: !!settings.showAlignSeen, outlines: settings.outlines !== false, terrainOver: !!settings.terrainOver,
      sunMoon: settings.sunMoon !== false, noGps: !!settings.noGps, compassLeads: leads(), band: band(), anchored: anchor?.src ?? null, locked: yawF.locked, waiting,
      lead: viewLead(), skyLive: skyLive() },
    sees: seesNow() ? (({ mountains, low, high, near, unsure, none, sure, sees: yes, at }) => ({ mountains: r3(mountains), low: r3(low), high: r3(high),
      near: r3(near), unsure: r3(unsure), none: r3(none), sure: r3(sure), sees: yes, age: Math.round(performance.now() - at) }))(seesNow()) : null,
    position: app.pos, view: { width: vw, height: vh, vFovDeg: settings.vFovDeg, zoom: app.zoom || 1, focal, autoScale: settings.autoScale !== false,
      anchor: anchor ? { src: anchor.src, yaw: anchor.yaw, pitch: anchor.pitch, ageS: Math.round((performance.now() - anchor.at) / 1000) } : null },
    device: { phone: app.phone ?? null, camera: camera.info ? { ...camera.info, ids: undefined } : null,
      screen: { width: screen.width, height: screen.height, dpr: devicePixelRatio }, userAgent: navigator.userAgent },
    pose: { heading: app.lastResult?.heading, pitch: app.lastResult?.pitch, alpha: t.alpha, beta: t.beta, gamma: t.gamma,
      alphaOffset: t.alphaOffset, manualYaw: t.manualYaw, manualPitch: t.manualPitch, declination: t.declination,
      // the phone's own compass as it came (iOS: the Compass app's heading, from magnetic north, and how far off iOS
      // says it may be)
      compass: t.compassRaw, compassAccuracy: t.compassAccuracy, followCompass: !!t.followCompass,
      // how much the compass counts now (1 about level, 0 tilted: the gyroscope carries), whether its offset is from a
      // level reading, and the jumps of its own the view did not take while Align held it to what the camera saw
      compassWeight: t.compassWeight(), compassFirm: !!t._compass?.firm, jumpBias: t.jumpBias, keepView: !!t.keepView,
      held: t.held, markers: t.markers.map(m => ({ src: m.src, heading: m.heading, ageS: Math.round((performance.now() - m.at) / 1000) })),
      compassDisagreeDeg: t.compassDisagreement(),
      gpsFix: app.gpsFix ?? null, gpsAccuracy: app.gpsAccuracy ?? null, eyeNudgeM: app.eyeNudge ?? 0,
      learned: { ...alignHooks.learned, fovSeen: fovSeen.length, placeSeen: placeSeen.length } },
    analysis: { width: FRAME_W, height: Math.round(FRAME_W * vh / vw), ppd, ext, drawn: round(rows.y), weight: round(rows.w), outlines },
    skyModel: { setting: !!settings.aiSky, ...maskState(), info: undefined },     // switched on; its worker running, ready, how fast
    last: alignHooks.last ? lastLook(alignHooks.last) : null,
    // the sun and the moon: where they are, and where they would be in the picture as drawn (analysis pixels);
    // with a look, whether it saw them and what that said, and the glow; what they said lately
    sky: skyRecord(r?.sky, basis, focal, vw, vh),
  };
  if (r) {
    // the line between sky and land Align found (rows at analysis size; 1 where taken for trees), the
    // candidates below its first steps (column x's j-th at x·k + j), and the line as the match took it
    doc.seen = r.line ? { y: round(r.line.y), tree: Array.from(r.line.tree), model: !!r.line.model,
      cand: r.line.cand ? { k: r.line.cand.k, y: round(r.line.cand.y) } : null, matched: r.matched ? round(r.matched.y) : null } : null;
    doc.match = { ok: r.ok, yawOk: r.yawOk, reason: r.reason, yawDeg: r.yawDeg, pitchDeg: r.pitchDeg, rollDeg: r.rollDeg,
      rmsDeg: r.rmsDeg, coverage: r.coverage, support: r.support, distinct: r.distinct, skyline: r.skyline, wide: r.wide,
      ms: r.ms, frameMs: r.frameMs, timing: r.timing ?? null, verified: r.verified ?? null,
      zoom: r.z ?? null, sigmaZoom: r.sigmaZoom ?? null, standM: r.E != null ? { east: r.E, north: r.N, up: r.U, sigma: r.sigmaPosM, sigmaUp: r.sigmaUpM } : null,
      nearCols: r.nearCols ?? null, farCols: r.farCols ?? null, outlines: r.outlines ?? null,
      puzzle: r.puzzle ?? null, traced: r.y ? round(r.y) : null };
  }
  return { doc, canvas: cv, look: r };
}

/** Start the loop (main.js, once). */
export function startAutoAlign() {
  clearInterval(timer);
  timer = setInterval(tick, 125);
  setState(settings.autoAlign === false ? 'off' : 'searching');
}
